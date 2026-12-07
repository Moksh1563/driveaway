const { GoogleGenAI } = require('@google/genai');
const fleet = require('../data/fleet.json');

// Recognises a car from one photo with a Google Gemini vision model (free tier of the Gemini API)
// and returns the fields the admin car form uses. The model knows production cars from every era
// and market, and judges from the whole car (grille, lights, badges, body lines, wheels), so it also
// names cars that are not in the fleet. Off until GEMINI_API_KEY is set.
// On the free tier Google may use what is sent to improve its products, and daily limits apply.

const MODEL = (process.env.GEMINI_MODEL || '').trim() || 'gemini-3.8-flash';
// The free tier often turns requests away with "high demand" (503) or a quota error, model by model.
// Then the next model is asked: which ones are free changes minute by minute, and all of these
// identify cars well (checked on real photos, including a car seen only from behind).
const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash'];
const MODELS = [...new Set([MODEL, ...FALLBACK_MODELS])];
const BUSY_STATUSES = new Set([429, 500, 503, 504]);
// Per model, so every attempt fits inside the website's 120-second wait
const REQUEST_TIMEOUT_MS = 35 * 1000;
// The website sends a shrunk JPEG well under this; the API itself takes inline requests up to 20 MB
const MAX_IMAGE_BYTES = Math.floor((5 * 1024 * 1024 * 3) / 4);
// Image types Gemini reads
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
// Gemini stops for these reasons when it will not answer about the image
const BLOCKED_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY', 'RECITATION']);

const TYPES = ['Hypercar', 'Supercar', 'Sports', 'Luxury', 'SUV', 'Sedan', 'Electric', 'Hatchback'];
const FUELS = ['Petrol', 'Diesel', 'Electric', 'Hybrid'];
const TRANSMISSIONS = ['Manual', 'Automatic'];
const LUGGAGE = ['Small', 'Medium', 'Large'];
const CONFIDENCE = ['high', 'medium', 'low'];
const MAX_RATE = 10000000;
const MAX_TEXT = { name: 80, company: 60, mileage: 40, description: 400, notes: 300 };

// The file's first bytes must match its declared type, so only real images are sent
const SIGNATURES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
const looksLike = (buffer, mediaType) => Boolean(SIGNATURES[mediaType] && SIGNATURES[mediaType](buffer));

const isConfigured = () => Boolean((process.env.GEMINI_API_KEY || '').trim());

const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    isCar: { type: 'boolean', description: 'False when the photo shows no car (or too little of one to judge)' },
    company: { type: 'string', description: 'Manufacturer, e.g. "BMW"' },
    name: { type: 'string', description: 'Make, model and the most specific variant you can tell, e.g. "BMW M4 Competition"' },
    type: { type: 'string', enum: TYPES },
    yearModel: { type: 'integer', description: 'Most likely model year of this generation; 0 when unknown' },
    fuelType: { type: 'string', enum: FUELS },
    transmission: { type: 'string', enum: TRANSMISSIONS },
    seats: { type: 'integer' },
    luggage: { type: 'string', enum: LUGGAGE },
    mileage: { type: 'string', description: 'Typical real-world efficiency, e.g. "12 kmpl", or "450 km range" for electric cars' },
    description: { type: 'string', description: 'One factual sentence for the listing' },
    suggestedDailyRate: { type: 'integer', description: 'Suggested rental price per day in Indian rupees' },
    confidence: { type: 'string', enum: CONFIDENCE },
    notes: { type: 'string', description: 'What the identification rests on, or what is uncertain' },
  },
  required: ['isCar', 'company', 'name', 'type', 'yearModel', 'fuelType', 'transmission', 'seats', 'luggage',
    'mileage', 'description', 'suggestedDailyRate', 'confidence', 'notes'],
  additionalProperties: false,
};

// One of the fleet's own listings per type, so suggested prices and descriptions match the site
const fleetExamples = TYPES
  .map((type) => fleet.find((car) => car.type === type))
  .filter(Boolean)
  .map((car) => `- ${car.name} (${car.type}, ${car.yearModel}): ₹${car.dailyRate}/day, "${car.mileage}". ${car.description}`)
  .join('\n');

const SYSTEM_PROMPT = `You identify cars from photos for Driveaway, a premium car rental company in Ahmedabad, India. An admin uploads one photo of a car and your answer fills in the car's listing.

How to identify the car:
- Work from every visible cue: badges and lettering, grille, headlight and tail-light signatures, body lines, window shape, wheels, mirrors, exhausts, aero parts and interior details if shown.
- Name the exact generation and variant when the cues support it (e.g. a facelift, a Competition or long-wheelbase version). When they don't, name the model you are sure of and say what is uncertain in notes.
- Always give your best identification, even for rare, old, modified or partly hidden cars, and set confidence to match: high when badges or unmistakable design cues confirm it, medium when it is very likely, low when it is a best guess.
- Set isCar to false only when the photo shows no car, or too little of one to judge.

How to fill the listing:
- type: Hypercar for the top tier (Bugatti, Koenigsegg, Pagani, Rimac, limited halo cars); Supercar for mid-engined exotics (Ferrari, Lamborghini, McLaren, Audi R8 and similar); Sports for performance coupes and roadsters (Porsche 911, BMW M4, Toyota Supra); Luxury for luxury sedans, grand tourers and limousines (Rolls-Royce, Bentley, Mercedes S-Class); Electric for battery-electric cars that fit none of those; otherwise SUV, Sedan or Hatchback by body style.
- yearModel, fuelType, transmission, seats, luggage (boot space: Small, Medium or Large) and mileage: the usual values for the identified variant as sold in India where it is sold there. Mileage in kmpl for fuel cars, as "N km range" for electric cars.
- description: one factual sentence of at most 200 characters in the style of the examples below (engine or powertrain and what sets the car apart). No marketing words.
- suggestedDailyRate: a whole number of rupees per day, in line with the fleet prices below and the car's value.

Listings from the current fleet:
${fleetExamples}`;

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const wholeNumberIn = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);

/** Model output -> safe car form fields (the schema is enforced by the API; this guards the ranges). */
const toCarFields = (raw) => {
  const maxYear = new Date().getFullYear() + 1;
  return {
    name: text(raw.name, MAX_TEXT.name),
    company: text(raw.company, MAX_TEXT.company),
    type: pick(raw.type, TYPES, 'Sedan'),
    yearModel: wholeNumberIn(raw.yearModel, 1900, maxYear),
    fuelType: pick(raw.fuelType, FUELS, 'Petrol'),
    transmission: pick(raw.transmission, TRANSMISSIONS, 'Automatic'),
    seats: wholeNumberIn(raw.seats, 1, 20) ?? 5,
    luggage: pick(raw.luggage, LUGGAGE, 'Medium'),
    mileage: text(raw.mileage, MAX_TEXT.mileage),
    description: text(raw.description, MAX_TEXT.description),
    dailyRate: wholeNumberIn(raw.suggestedDailyRate, 1, MAX_RATE),
  };
};

/** An error whose status and message the controller can pass straight to the admin. */
class RecognitionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let defaultClient = null;
const getClient = () => {
  if (!defaultClient) defaultClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY.trim() });
  return defaultClient;
};

const DECLINED = 'This photo could not be analysed. Try another photo of the car.';
const NOT_FINISHED = 'Recognition did not finish. Please try again.';

/** Stops with a clear message when Gemini blocked the photo or cut its answer short. */
const checkFinished = (response) => {
  if (response.promptFeedback?.blockReason) throw new RecognitionError(422, DECLINED);
  const finishReason = response.candidates?.[0]?.finishReason;
  if (BLOCKED_FINISH.has(finishReason)) throw new RecognitionError(422, DECLINED);
  if (finishReason === 'MAX_TOKENS') throw new RecognitionError(502, NOT_FINISHED);
};

const requestFor = (model, { buffer, mediaType }) => ({
  model,
  contents: [{
    role: 'user',
    parts: [
      { inlineData: { mimeType: mediaType, data: buffer.toString('base64') } },
      { text: 'Identify this car and fill in its listing.' },
    ],
  }],
  config: {
    systemInstruction: SYSTEM_PROMPT,
    responseMimeType: 'application/json',
    responseJsonSchema: RESULT_SCHEMA,
    httpOptions: { timeout: REQUEST_TIMEOUT_MS },
  },
});

// Gemini said it is busy, or the connection to Google dropped before it answered
const worthRetrying = (err) => Boolean(err) && (BUSY_STATUSES.has(err.status) || (err instanceof TypeError && /fetch failed/i.test(err.message)));

/** Asks each model in turn while Gemini is busy or unreachable; any other error stops at once. */
const askGemini = async (client, image) => {
  for (const [index, model] of MODELS.entries()) {
    try {
      return { response: await client.models.generateContent(requestFor(model, image)), model };
    } catch (err) {
      const last = index === MODELS.length - 1;
      if (last || !worthRetrying(err)) throw err;
    }
  }
  throw new Error('No Gemini model to ask');
};

/**
 * Identifies the car in an image.
 * @param {{ buffer: Buffer, mediaType: string }} image
 * @param {{ client?: { models: { generateContent: Function } } }} [options] client is swapped in by tests
 * @returns {Promise<{ car: object, confidence: 'high'|'medium'|'low', notes: string, model: string }>}
 */
const recognizeCar = async ({ buffer, mediaType }, { client } = {}) => {
  if (!MEDIA_TYPES.has(mediaType)) throw new RecognitionError(400, 'Use a JPG, PNG or WEBP photo for recognition');
  if (!buffer || !buffer.length) throw new RecognitionError(400, 'No image file provided');
  if (buffer.length > MAX_IMAGE_BYTES) throw new RecognitionError(413, 'This photo is too large to recognise. Use one under 3.7 MB.');
  if (!looksLike(buffer, mediaType)) throw new RecognitionError(400, 'This file is not a valid image. Use a JPG, PNG or WEBP photo.');

  const { response, model } = await askGemini(client || getClient(), { buffer, mediaType });
  checkFinished(response);

  let raw;
  try {
    raw = JSON.parse(typeof response.text === 'string' ? response.text : '');
  } catch {
    throw new RecognitionError(502, 'Recognition gave an unreadable answer. Please try again.');
  }
  if (!raw || raw.isCar !== true) throw new RecognitionError(422, 'No car was found in this photo. Use a photo that shows the car clearly.');

  const car = toCarFields(raw);
  if (!car.name || !car.company) throw new RecognitionError(422, 'The car in this photo could not be identified. Try a clearer photo.');
  return {
    car,
    confidence: pick(raw.confidence, CONFIDENCE, 'low'),
    notes: text(raw.notes, MAX_TEXT.notes),
    model: response.modelVersion || model,
  };
};

module.exports = { recognizeCar, isConfigured, toCarFields, RecognitionError, MEDIA_TYPES, MAX_IMAGE_BYTES };

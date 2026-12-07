/**
 * Unit tests for car recognition (utils/carRecognition.js). No network: a fake client stands in for
 * the Google Gen AI SDK and returns what the Gemini API would.
 * Run with:  cd server && npm test
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { recognizeCar, toCarFields, RecognitionError } = require('../utils/carRecognition');

// Starts with the JPEG signature, as a real photo does
const PHOTO = { buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('rest-of-jpeg')]), mediaType: 'image/jpeg' };

const answer = (overrides = {}) => ({
  isCar: true,
  company: 'Porsche',
  name: 'Porsche 911 GT3 RS',
  type: 'Sports',
  yearModel: 2023,
  fuelType: 'Petrol',
  transmission: 'Automatic',
  seats: 2,
  luggage: 'Small',
  mileage: '7 kmpl',
  description: 'Naturally aspirated 4.0-litre flat-six with active aero and a swan-neck rear wing.',
  suggestedDailyRate: 45000,
  confidence: 'high',
  notes: 'RS badging and the roof fins confirm the 992 GT3 RS.',
  ...overrides,
});

/** A stand-in for the SDK client that records the request and replies with the given response. */
const fakeClient = (response) => {
  const calls = [];
  return {
    calls,
    models: { generateContent: async (params) => { calls.push(params); return response; } },
  };
};
const replyWith = (body, extra = {}) => fakeClient({
  modelVersion: 'gemini-3.8-flash',
  candidates: [{ finishReason: 'STOP' }],
  text: JSON.stringify(body),
  ...extra,
});

const rejectsWith = (promise, status) => assert.rejects(promise, (err) => err instanceof RecognitionError && err.status === status);

test('a recognised car comes back as car form fields, with confidence and notes', async () => {
  const client = replyWith(answer());
  const result = await recognizeCar(PHOTO, { client });

  assert.deepEqual(result.car, {
    name: 'Porsche 911 GT3 RS',
    company: 'Porsche',
    type: 'Sports',
    yearModel: 2023,
    fuelType: 'Petrol',
    transmission: 'Automatic',
    seats: 2,
    luggage: 'Small',
    mileage: '7 kmpl',
    description: 'Naturally aspirated 4.0-litre flat-six with active aero and a swan-neck rear wing.',
    dailyRate: 45000,
  });
  assert.equal(result.confidence, 'high');
  assert.match(result.notes, /992 GT3 RS/);
});

test('the request sends the photo to the free Gemini model with a strict JSON schema', async () => {
  const client = replyWith(answer());
  await recognizeCar(PHOTO, { client });

  const [params] = client.calls;
  assert.equal(params.model, 'gemini-3.8-flash');
  const image = params.contents[0].parts.find((part) => part.inlineData);
  assert.equal(image.inlineData.mimeType, 'image/jpeg');
  assert.equal(image.inlineData.data, PHOTO.buffer.toString('base64'));
  assert.equal(params.config.responseMimeType, 'application/json');
  assert.equal(params.config.responseJsonSchema.additionalProperties, false);
  assert.match(params.config.systemInstruction, /Listings from the current fleet/);
});

test('when the main model is busy, the lighter fallback model answers instead', async () => {
  const models = [];
  const client = {
    models: {
      generateContent: async (params) => {
        models.push(params.model);
        if (params.model === 'gemini-3.8-flash') throw Object.assign(new Error('high demand'), { status: 503 });
        return { modelVersion: params.model, candidates: [{ finishReason: 'STOP' }], text: JSON.stringify(answer()) };
      },
    },
  };
  const result = await recognizeCar(PHOTO, { client });
  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert.equal(result.model, 'gemini-3.5-flash-lite');
  assert.equal(result.car.name, 'Porsche 911 GT3 RS');
});

test('a dropped connection to Google is retried on the fallback model', async () => {
  const models = [];
  const client = {
    models: {
      generateContent: async (params) => {
        models.push(params.model);
        if (models.length === 1) throw new TypeError('fetch failed');
        return { modelVersion: params.model, candidates: [{ finishReason: 'STOP' }], text: JSON.stringify(answer()) };
      },
    },
  };
  const result = await recognizeCar(PHOTO, { client });
  assert.equal(models.length, 2);
  assert.equal(result.car.company, 'Porsche');
});

test('a bad key is not retried on the fallback model', async () => {
  let calls = 0;
  const client = { models: { generateContent: async () => { calls += 1; throw Object.assign(new Error('API key not valid'), { status: 400 }); } } };
  await assert.rejects(recognizeCar(PHOTO, { client }), (err) => err.status === 400);
  assert.equal(calls, 1);
});

test('a photo without a car is refused with 422', async () => {
  await rejectsWith(recognizeCar(PHOTO, { client: replyWith(answer({ isCar: false })) }), 422);
});

test('a blocked photo and an unfinished or unreadable answer are reported, not filled in', async () => {
  await rejectsWith(recognizeCar(PHOTO, { client: replyWith(answer(), { promptFeedback: { blockReason: 'SAFETY' } }) }), 422);
  await rejectsWith(recognizeCar(PHOTO, { client: replyWith(answer(), { candidates: [{ finishReason: 'SAFETY' }] }) }), 422);
  await rejectsWith(recognizeCar(PHOTO, { client: replyWith(answer(), { candidates: [{ finishReason: 'MAX_TOKENS' }] }) }), 502);
  await rejectsWith(recognizeCar(PHOTO, { client: fakeClient({ candidates: [{ finishReason: 'STOP' }], text: 'not json' }) }), 502);
});

test('unsupported, empty, oversized and mislabelled photos are refused before any request', async () => {
  const client = replyWith(answer());
  await rejectsWith(recognizeCar({ buffer: PHOTO.buffer, mediaType: 'image/gif' }, { client }), 400);
  await rejectsWith(recognizeCar({ buffer: Buffer.alloc(0), mediaType: 'image/png' }, { client }), 400);
  await rejectsWith(recognizeCar({ buffer: Buffer.alloc(4 * 1024 * 1024), mediaType: 'image/png' }, { client }), 413);
  // Labelled PNG, but the bytes are not an image
  await rejectsWith(recognizeCar({ buffer: Buffer.from('<?php echo 1; ?>'), mediaType: 'image/png' }, { client }), 400);
  assert.equal(client.calls.length, 0);
});

test('out-of-range values are dropped or replaced with safe defaults', () => {
  const fields = toCarFields(answer({
    type: 'Spaceship', fuelType: 'Steam', transmission: 'CVT', luggage: 'Huge',
    yearModel: 0, seats: 99, suggestedDailyRate: -5, name: `  ${'x'.repeat(200)}  `,
  }));
  assert.equal(fields.type, 'Sedan');
  assert.equal(fields.fuelType, 'Petrol');
  assert.equal(fields.transmission, 'Automatic');
  assert.equal(fields.luggage, 'Medium');
  assert.equal(fields.yearModel, null);
  assert.equal(fields.seats, 5);
  assert.equal(fields.dailyRate, null);
  assert.equal(fields.name.length, 80);
});

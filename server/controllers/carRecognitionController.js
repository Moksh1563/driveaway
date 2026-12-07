const multer = require('multer');
const { ApiError } = require('@google/genai');
const { normalizeType, uploadErrorMessage } = require('../middleware/uploadMiddleware');
const { recognizeCar, isConfigured, RecognitionError, MEDIA_TYPES, MAX_IMAGE_BYTES } = require('../utils/carRecognition');

// One photo, kept in memory only: recognition never stores it (the editor uploads the photo for the
// listing separately, through /api/upload)
const recognitionUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 1 },
  fileFilter: (req, file, cb) => {
    if (MEDIA_TYPES.has(normalizeType(file.mimetype))) return cb(null, true);
    const err = new Error('Use a JPG, PNG or WEBP photo for recognition');
    err.code = 'INVALID_FILE_TYPE';
    return cb(err);
  },
}).single('image');

const NOT_SET_UP = 'Car recognition is not set up on this server (GEMINI_API_KEY is missing).';

// Problems talking to the recognition service, in words an admin can act on. Details go to the log.
// Gemini answers a wrong or missing key with 400 ("API key not valid") or 401/403.
const badKey = (err) => [401, 403].includes(err.status) || (err.status === 400 && /api[ _]?key/i.test(err.message || ''));
const serviceError = (err) => {
  if (err instanceof ApiError && badKey(err)) {
    return { status: 503, message: 'Car recognition is not set up correctly on this server (check GEMINI_API_KEY).' };
  }
  if (err instanceof ApiError && err.status === 429) {
    return { status: 503, message: "Car recognition has reached the free plan's limit for now. Try again later, or fill in the details by hand." };
  }
  if ((err instanceof ApiError && [500, 503].includes(err.status)) || (err instanceof TypeError && /fetch failed/i.test(err.message))) {
    return { status: 503, message: "Google's free car recognition is busy right now. Try again in a minute, or fill in the details by hand." };
  }
  if (err && (err.name === 'AbortError' || err.status === 504 || /timed? ?out|deadline/i.test(err.message || ''))) {
    return { status: 504, message: 'Car recognition took too long. Please try again.' };
  }
  return { status: 502, message: 'Car recognition is unavailable right now. Please try again, or fill in the details by hand.' };
};

// @desc    Recognise the car in a photo and return the details for the car form
// @route   POST /api/cars/recognize  (multipart, field "image")
// @access  Private/Admin (rate limited)
exports.recognizeCarFromPhoto = (req, res) => {
  if (!isConfigured()) return res.status(503).json({ message: NOT_SET_UP });

  recognitionUpload(req, res, async (uploadErr) => {
    if (uploadErr) {
      const message = uploadErr.code === 'LIMIT_FILE_SIZE'
        ? 'This photo is too large to recognise. Use one under 3.7 MB.'
        : uploadErrorMessage(uploadErr);
      return res.status(400).json({ message });
    }
    if (!req.file) return res.status(400).json({ message: 'No image file provided' });

    try {
      const result = await recognizeCar({ buffer: req.file.buffer, mediaType: normalizeType(req.file.mimetype) });
      res.json(result);
    } catch (err) {
      if (err instanceof RecognitionError) return res.status(err.status).json({ message: err.message });
      console.error('Car recognition failed:', err && err.message);
      const { status, message } = serviceError(err);
      res.status(status).json({ message });
    }
  });
};

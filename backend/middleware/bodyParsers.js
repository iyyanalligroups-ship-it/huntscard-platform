const express = require('express');

// JSON body limit. Express's default is 100kb, which is too small for a phone-contacts import (about 700 contacts fill it);
// 1mb holds several thousand and is the same limit Huntsworld uses.
// Photos and videos are NOT affected: they are uploaded as multipart files with their own limits (multer in routes/).
// Change with JSON_BODY_LIMIT in .env (for example 2mb); default 1mb.
function createBodyParsers(env = process.env) {
  return [express.json({ limit: env.JSON_BODY_LIMIT || '1mb' })];
}

// A body that is too big or is not valid JSON is the client's mistake, not a server fault:
// answer 413 / 400 (not 500, not an error report) with a plain message.
function bodyErrorResponse(err) {
  if (!err) return null;
  if (err.type === 'entity.too.large') return { status: 413, error: 'Request body is too large.' };
  if (err.type === 'entity.parse.failed') return { status: 400, error: 'Invalid JSON in the request body.' };
  if (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') return { status: 415, error: 'Unsupported content encoding.' };
  if (err.type === 'request.aborted' || err.type === 'request.size.invalid') return { status: 400, error: 'The request body could not be read.' };
  return null;
}

module.exports = { createBodyParsers, bodyErrorResponse };

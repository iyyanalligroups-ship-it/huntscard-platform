const { isPrivatePath, verifySignature, signDeep, stripDeep } = require('../utils/privateFiles');

// 1) Every JSON answer: the private file addresses inside it are signed on the way out, so the apps and sites show the
//    image from the link they received, unchanged. Every JSON request body: a signature copied back from such a link is
//    removed, so the database keeps the plain address.
function signPrivateFiles(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    try {
      req.body = stripDeep(req.body);
    } catch {
      /* leave the body as it came */
    }
  }
  const send = res.json.bind(res);
  res.json = (body) => {
    try {
      if (body && typeof body === 'object') {
        const text = JSON.stringify(body);
        if (text.includes('/uploads/')) body = signDeep(JSON.parse(text));
      }
    } catch {
      /* a link that cannot be signed is sent as it is: the file route will refuse it rather than show it */
    }
    return send(body);
  };
  next();
}

// 2) Gate in front of the static /uploads folder: contact photos and custom card designs open only with a signed,
//    unexpired link made by this API. Everything else in /uploads stays public (it is shown on public pages).
function requireSignedLink(req, res, next) {
  // req.path inside app.use('/uploads', ...) has no "/uploads" in front: put it back
  const pathname = `/uploads${req.path}`;

  // A real address never climbs out of its folder. Refuse any path that does, also when it is written with encoded
  // slashes or backslashes, so "/uploads/logos/..%2Fcontact-photos%2Fx" cannot reach a private file.
  let decoded;
  try {
    decoded = decodeURIComponent(pathname).split(String.fromCharCode(92)).join('/');
  } catch {
    return res.status(400).json({ error: 'Bad file address.' });
  }
  if (decoded.includes(String.fromCharCode(0)) || /(^|\/)\.\.(\/|$)/.test(decoded)) {
    return res.status(403).json({ error: 'Bad file address.' });
  }

  if (!isPrivatePath(pathname)) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();

  if (!verifySignature(pathname, req.query.e, req.query.s)) {
    return res.status(403).json({ error: 'This file is private. Open it from the app or site you are logged in to.' });
  }
  // a signed link is for one person for a short time: never keep it in a shared cache
  res.setHeader('Cache-Control', 'private, max-age=300');
  next();
}

module.exports = { signPrivateFiles, requireSignedLink };

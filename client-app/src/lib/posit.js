// The AR view's pose maths (js-aruco2's POSIT). The library's files are old "attach to a global" scripts; vite.config.js
// (arucoEsmPlugin) turns them into normal ES modules at build time, so nothing here needs eval / new Function, which the site's
// Content-Security-Policy does not allow.
export { POS } from 'js-aruco2/src/posit1.js';

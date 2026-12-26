// One-off cleanup: Magic Business Card no longer supports a 3D model, so remove the ones clients already uploaded.
// Safe by default: it only REPORTS what it would remove. Pass --apply to clear the fields and delete the files.
//
//   node scripts/purge-magic-models.js            (dry run, nothing changes)
//   node scripts/purge-magic-models.js --apply    (clears modelUrl/modelType and deletes the uploaded model files)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const MagicBusinessCard = require('../models/MagicBusinessCard');

const DIR = path.join(__dirname, '..', 'uploads', 'magic-cards');

(async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGODB_URI);
  const docs = await MagicBusinessCard.find({ modelUrl: { $nin: [null, ''] } }).select('clientId cardNumber modelUrl modelType');
  console.log(`${docs.length} Magic Business Card(s) have a 3D model.${apply ? '' : ' (dry run -- pass --apply to remove them)'}`);
  for (const doc of docs) {
    console.log(` - ${doc.clientId} card #${doc.cardNumber ?? '-'}  ${doc.modelType || ''}  ${doc.modelUrl}`);
    if (!apply) continue;
    // Only delete the file if no other card still points at it.
    const file = path.join(DIR, path.basename(doc.modelUrl));
    await MagicBusinessCard.updateOne({ _id: doc._id }, { $set: { modelUrl: null, modelType: null } });
    const stillUsed = await MagicBusinessCard.exists({ modelUrl: doc.modelUrl });
    if (!stillUsed) fs.unlink(file, () => {});
  }
  if (apply) console.log('Done.');
  await mongoose.disconnect();
})().catch((err) => { console.error(err); process.exit(1); });

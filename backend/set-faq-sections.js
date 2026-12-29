// Puts every FAQ entry under a heading and orders the list heading by heading.
//   node set-faq-sections.js           -> dry run (prints the plan, writes nothing)
//   node set-faq-sections.js --apply   -> sets `section` and renumbers `order`; text and hidden/visible flags are not touched
// An entry that is not listed below keeps no heading and goes last.
require('dotenv').config();
const mongoose = require('mongoose');
const FaqEntry = require('./models/FaqEntry');

const SECTIONS = {
  'The basics': ['What is HuntsTAG?', 'Does the other person need an app?', "What if the other person's phone doesn't support NFC?", 'Can I update my profile after I order a card?', 'What can people do from my profile?'],
  Features: ['How does AR work?', 'What are Zing and Magic AR?', 'What is Magic Business Card?', 'How is Magic Business Card different from AR?', 'What is Magic Poster?', 'What is Exchange Contact?', 'What if I lose or change my phone?', 'What is HuntsWorld?'],
  'Orders and support': ['What plans are available?', 'Can I use my own design?', 'How do I pay?', 'Do you deliver across India?', 'What if I lose my card?', 'What if my card is damaged?', 'Can I cancel my order?', 'How do I track my order?', 'Can I order for my whole team?', 'How do I get help?'],
  'HuntsTAG ID (caller ID)': ['What is HuntsTAG ID?', 'Do I need to install an app?', 'Where do I get the app?', 'Whose details will I see?', "Can I see the caller's full profile?", 'Do I pay extra for HuntsTAG ID?', 'Does it work on iPhone?'],
};
const norm = (q) => q.toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const all = await FaqEntry.find().sort({ order: 1, createdAt: 1 });
  const left = [...all];
  const plan = [];
  for (const [section, questions] of Object.entries(SECTIONS)) {
    for (const q of questions) {
      const i = left.findIndex((e) => norm(e.question) === norm(q));
      if (i >= 0) plan.push({ entry: left.splice(i, 1)[0], section });
    }
  }
  left.forEach((entry) => plan.push({ entry, section: '' }));
  plan.forEach((p, i) => console.log(`${String(i).padStart(2)} [${p.section || '(no heading)'}] ${p.entry.question}`));
  if (process.argv.includes('--apply')) {
    for (let i = 0; i < plan.length; i += 1) await FaqEntry.updateOne({ _id: plan[i].entry._id }, { $set: { section: plan[i].section, order: i } });
    console.log(`Updated ${plan.length} entries.`);
  } else console.log('\nDry run. Add --apply to write.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

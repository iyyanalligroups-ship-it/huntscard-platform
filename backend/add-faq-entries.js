// Adds the questions from HuntsTAG-FAQ.html to the admin-managed FAQ (FaqEntry), without duplicating what is already there.
//   node add-faq-entries.js            -> dry run: prints what would be added / skipped, writes nothing
//   node add-faq-entries.js --apply    -> inserts the new ones after the existing entries (existing ones are never changed)
// A question is skipped when it matches an existing one (same text ignoring case/punctuation) or is listed in SAME_AS below.
// WITHHELD questions quote prices / delivery days, which the site-content rules ban in fixed copy: add them from the admin
// panel only if that is really wanted.
require('dotenv').config();
const mongoose = require('mongoose');
const FaqEntry = require('./models/FaqEntry');

const NEW = [
  ['What is HuntsTAG?', 'An NFC smart card that shares your profile with a tap. A QR code on the card does the same job.'],
  ['Does the other person need an app?', "No. Your profile opens in their phone's browser."],
  ["What if their phone doesn't support NFC?", 'They scan the QR code on your card. It opens the same profile page.'],
  ['Can I change my details after I get the card?', 'Yes. Update them in your dashboard. The same card shows the new details, so there is no reprint.'],
  ['What can people do from my profile?', 'Save your contact, call, WhatsApp or email you, see your portfolio and videos, and book an appointment.'],
  ['What is Zing?', "Tap the Zing button in your dashboard to send your contact card straight to the other person's phone. It is included on Nova, Custom Card and Limited Edition."],
  ['What is AR on my card?', 'A video, photo or 3D model floats above your card on the phone camera, with your contact and social links. You arrange it in AR Layout. It is included on selected plans.'],
  ['What is Magic Business Card?', 'Scan the QR, point the camera at your card, and your own video plays on the card. You can use your business advertisement video, and add a 3D model. It is included on Custom Card and Limited Edition.'],
  ['How is Magic Business Card different from AR?', 'With AR, your content floats above the card, and the card picture does not turn into a video. With Magic Business Card, the picture on the card itself turns into your video. Magic Business Card also has more customisation options than AR.'],
  ['What is Magic Poster?', 'A printed poster that plays a video when you point a phone at it. No app or login is needed.'],
  ['What is Exchange Contact?', 'Visitors can leave their own details on your profile, so you get their contact too.'],
  ['What if I lose or change my phone?', 'Contacts you back up to your HuntsTAG account stay there. Log in on the new phone to get them back.'],
  ['What is HuntsWorld?', 'A separate business listing platform. If you have a listing there, your HuntsTAG profile can link to it.'],
  ['What do the cards cost?', 'Premium ₹499, Elite ₹799, Nova ₹999, Limited Edition ₹1,300, Custom Card ₹1,500.', 'withheld: quotes prices'],
  ['Can I use my own design?', 'Yes. Choose Custom Card and upload the front and back at checkout.'],
  ['How do I pay?', 'By UPI or card through Razorpay. Every order gets a GST invoice.'],
  ['Do you deliver across India?', 'Yes.'],
  ['How many days does delivery take?', 'Tamil Nadu and Puducherry: 2 to 3 days. Bengaluru, Kerala, Andhra Pradesh and Hyderabad: about 4 days. North India: about 6 days.', 'withheld: quotes delivery times'],
  ['What if I lose my card?', 'Log in to your account, choose that card and deactivate it to block it. To get a replacement, you buy a new card.'],
  ['What if my card is damaged?', "You need to buy a new card at the card's price."],
  ['Can I cancel my order?', 'Yes, within one day of ordering and before it is dispatched. You get a full refund. After one day, or once it is dispatched, the order cannot be cancelled.'],
  ['How do I track my order?', 'Log in and open the Track page. The tracking ID appears once the order ships.'],
  ['Can I order for my whole team?', 'Yes. Use Request a quote on the website.'],
  ['How do I get help?', 'Send a message from the Contact Us page, or log in and chat with support.'],
  ['What is HuntsTAG ID?', 'A caller ID feature included with your HuntsTAG card. When one HuntsTAG user calls another, their name and business appear.'],
  ['Do I need to install an app?', 'Yes. HuntsTAG ID works only with the HuntsTAG app.'],
  ['Where do I get the app?', 'Download the Android APK from huntstag.com.'],
  ['Whose details will I see?', 'Details appear when both you and the caller are on HuntsTAG.'],
  ["Can I see the caller's full profile?", 'Yes. Tap View Profile.'],
  ['Do I pay extra for HuntsTAG ID?', 'No. It is activated when you buy a HuntsTAG card. You pay once and use it for life.'],
  ['Does it work on iPhone?', 'Not at present. The HuntsTAG app is for Android only. Your card profile still opens in a web browser.'],
];
// new question (normalised) -> existing question it repeats, judged by meaning
const SAME_AS = {
  'what is zing': 'What are Zing and Magic AR?',
  'what is ar on my card': 'How does AR work?',
  'what do the cards cost': 'What plans are available?',
  'what if their phone doesnt support nfc': "What if the other person's phone doesn't support NFC?",
  'can i change my details after i get the card': 'Can I update my profile after I order a card?',
};
const norm = (q) => q.toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
  const existing = await FaqEntry.find().sort({ order: 1 });
  const have = new Set(existing.map((e) => norm(e.question)));
  const toAdd = [];
  for (const [question, answer, withheld] of NEW) {
    const n = norm(question);
    if (have.has(n)) { console.log(`SKIP duplicate     : ${question}`); continue; }
    if (SAME_AS[n]) { console.log(`SKIP same meaning  : ${question}   (existing: "${SAME_AS[n]}")`); continue; }
    if (withheld) { console.log(`SKIP ${withheld.padEnd(24)}: ${question}`); continue; }
    have.add(n); toAdd.push({ question, answer });
    console.log(`ADD                : ${question}`);
  }
  if (process.argv.includes('--apply')) {
    let order = existing.reduce((m, e) => Math.max(m, e.order || 0), 0);
    // keep "Still have a question?" last: it is inserted after the new ones
    const last = existing.find((e) => norm(e.question) === 'still have a question');
    const docs = toAdd.map((e) => ({ ...e, order: ++order }));
    await FaqEntry.insertMany(docs);
    if (last) { await FaqEntry.updateOne({ _id: last._id }, { order: ++order }); }
    console.log(`Inserted ${docs.length} entries.`);
  } else console.log(`\nDry run: ${toAdd.length} would be added. Nothing written. Add --apply to write.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

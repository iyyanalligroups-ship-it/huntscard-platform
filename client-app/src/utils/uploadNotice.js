// DPDP Rule 3: before personal data is collected, say what is taken, why, who sees it and how long it stays.
// This adds that notice to EVERY file upload on the site without touching each page: the first time a person opens a
// file picker for a kind of upload, a short notice (English, then Hindi) is shown; after they agree it is remembered on
// this browser. (If the browser does not open the picker straight after "OK", clicking the button once more does.)

const TEXT = {
  contact: {
    en: 'About contact photos\n\nWhat we take: the photo you choose for a contact.\nWhy: to show it next to that contact in your own contacts list.\nWho sees it: only you (and HuntsTAG staff who support your account). It is not shown on your public card.\nHow long: until you remove it or close your account. Only add photos of people who are fine with it.',
    hi: 'संपर्क की फ़ोटो के बारे में\n\nहम क्या लेते हैं: संपर्क के लिए आपकी चुनी हुई फ़ोटो।\nक्यों: आपकी संपर्क सूची में उस संपर्क के साथ दिखाने के लिए।\nकौन देखता है: केवल आप (और आपके खाते की सहायता करने वाले HuntsTAG कर्मचारी)। यह आपके सार्वजनिक कार्ड पर नहीं दिखती।\nकितने समय तक: जब तक आप इसे हटाएँ या खाता बंद करें। केवल उन्हीं लोगों की फ़ोटो जोड़ें जिन्हें कोई आपत्ति नहीं।',
  },
  design: {
    en: 'About your card design\n\nWhat we take: the front and back artwork you choose.\nWhy: to print your custom card.\nWho sees it: HuntsTAG staff who prepare and print your order. It is not shown publicly.\nHow long: until your order is complete and for as long as we must keep order records, or until you close your account.',
    hi: 'आपके कार्ड डिज़ाइन के बारे में\n\nहम क्या लेते हैं: आपके चुने हुए आगे और पीछे के डिज़ाइन।\nक्यों: आपका कस्टम कार्ड छापने के लिए।\nकौन देखता है: आपका ऑर्डर तैयार और प्रिंट करने वाले HuntsTAG कर्मचारी। यह सार्वजनिक रूप से नहीं दिखता।\nकितने समय तक: ऑर्डर पूरा होने तक और जब तक ऑर्डर रिकॉर्ड रखना आवश्यक है, या खाता बंद करने तक।',
  },
  card: {
    en: 'About your card pictures and files\n\nWhat we take: the photo, banner, logo, video or 3D file you choose.\nWhy: to show on your digital card and your AR experience.\nWho sees it: everyone who taps or scans your card.\nHow long: until you remove it or close your account. Do not upload pictures of other people without their permission.',
    hi: 'आपके कार्ड की फ़ोटो और फ़ाइलों के बारे में\n\nहम क्या लेते हैं: आपकी चुनी हुई फ़ोटो, बैनर, लोगो, वीडियो या 3D फ़ाइल।\nक्यों: आपके डिजिटल कार्ड और AR अनुभव पर दिखाने के लिए।\nकौन देखता है: कार्ड को टैप या स्कैन करने वाला हर व्यक्ति।\nकितने समय तक: जब तक आप इसे हटाएँ या खाता बंद करें। दूसरे लोगों की फ़ोटो उनकी अनुमति के बिना अपलोड न करें।',
  },
};

function kindFor(pathname) {
  if (pathname.includes('/contacts')) return 'contact';
  if (pathname.includes('/shop') || pathname.includes('/upgrade')) return 'design';
  return 'card';
}

let passing = false;

export function installUploadNotice() {
  if (typeof document === 'undefined') return;
  document.addEventListener(
    'click',
    (event) => {
      const input = event.target;
      if (passing || !(input instanceof HTMLInputElement) || input.type !== 'file') return;
      const kind = kindFor(window.location.pathname);
      const key = `upload-notice-${kind}`;
      try {
        if (localStorage.getItem(key) === '1') return;
      } catch {
        return; // storage blocked: do not get in the way
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const { en, hi } = TEXT[kind];
      if (window.confirm(`${en}\n\n${hi}\n\nOK = I agree, continue / ठीक है = मैं सहमत हूँ, आगे बढ़ें`)) {
        try {
          localStorage.setItem(key, '1');
        } catch {
          /* ignore */
        }
        passing = true;
        try {
          input.click();
        } finally {
          passing = false;
        }
      }
    },
    true
  );
}

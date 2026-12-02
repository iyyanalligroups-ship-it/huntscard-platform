import { Alert } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// DPDP Rule 3: before personal data is collected, say what is taken, why, who sees it and how long it stays.
// The notice (English, then Hindi) is shown the first time a person picks a file of each kind, then remembered.

const NOTICES = {
  card: {
    title: 'About your card pictures and files / आपके कार्ड की फ़ोटो और फ़ाइलें',
    body:
      'What we take: the photo, banner, logo, video or 3D file you choose.\nWhy: to show on your digital card and your AR experience.\nWho sees it: everyone who taps or scans your card.\nHow long: until you remove it or close your account. Do not upload pictures of other people without their permission.\n\n' +
      'हम क्या लेते हैं: आपकी चुनी हुई फ़ोटो, बैनर, लोगो, वीडियो या 3D फ़ाइल।\nक्यों: आपके डिजिटल कार्ड और AR अनुभव पर दिखाने के लिए।\nकौन देखता है: कार्ड को टैप या स्कैन करने वाला हर व्यक्ति।\nकितने समय तक: जब तक आप इसे हटाएँ या खाता बंद करें। दूसरों की फ़ोटो उनकी अनुमति के बिना अपलोड न करें।',
  },
  design: {
    title: 'About your card design / आपके कार्ड का डिज़ाइन',
    body:
      'What we take: the front and back artwork you choose.\nWhy: to print your custom card.\nWho sees it: HuntsTAG staff who prepare and print your order. It is not shown publicly.\nHow long: until your order is complete and for as long as we must keep order records, or until you close your account.\n\n' +
      'हम क्या लेते हैं: आपके चुने हुए आगे और पीछे के डिज़ाइन।\nक्यों: आपका कस्टम कार्ड छापने के लिए।\nकौन देखता है: आपका ऑर्डर तैयार और प्रिंट करने वाले HuntsTAG कर्मचारी। यह सार्वजनिक नहीं दिखता।\nकितने समय तक: ऑर्डर पूरा होने तक और जब तक ऑर्डर रिकॉर्ड रखना आवश्यक है, या खाता बंद करने तक।',
  },
  contacts: {
    title: 'About importing contacts / संपर्क इम्पोर्ट करना',
    body:
      'What we take: the names, numbers and details in the file or phone contacts you choose.\nWhy: to keep them in your own contacts list on HuntsTAG.\nWho sees it: only you (and HuntsTAG staff who support your account). It is not shown on your public card.\nHow long: until you delete them or close your account. Only import details of people who are fine with it.\n\n' +
      'हम क्या लेते हैं: आपकी चुनी हुई फ़ाइल या फ़ोन संपर्कों के नाम, नंबर और विवरण।\nक्यों: HuntsTAG पर आपकी अपनी संपर्क सूची में रखने के लिए।\nकौन देखता है: केवल आप (और आपके खाते की सहायता करने वाले कर्मचारी)। यह आपके सार्वजनिक कार्ड पर नहीं दिखता।\nकितने समय तक: जब तक आप हटाएँ या खाता बंद करें। केवल उन्हीं के विवरण इम्पोर्ट करें जिन्हें कोई आपत्ति नहीं।',
  },
};

/** Resolves true when the person agrees to continue (or already agreed before), false when they cancel. */
export async function confirmUploadNotice(kind) {
  const notice = NOTICES[kind] || NOTICES.card;
  const key = `upload-notice-${kind}`;
  try {
    if ((await SecureStore.getItemAsync(key)) === '1') return true;
  } catch { /* storage unavailable: just show the notice */ }
  const agreed = await new Promise((resolve) => {
    Alert.alert(notice.title, notice.body, [
      { text: 'Cancel / रद्द करें', style: 'cancel', onPress: () => resolve(false) },
      { text: 'I agree / मैं सहमत हूँ', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
  if (agreed) { try { await SecureStore.setItemAsync(key, '1'); } catch { /* ignore */ } }
  return agreed;
}

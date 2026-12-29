import { requireNativeComponent } from 'react-native';

// The app's own AR camera (Android, ARCore) -- native code in android/.../ar. Not available in Expo Go: needs the built app.
export default requireNativeComponent('HuntsArView');

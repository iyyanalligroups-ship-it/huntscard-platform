import { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Glyph } from './Glyph.js';
import { colors } from '../theme/colors.js';

// Drop-in for <Image> with a remote picture: when the picture is missing or fails to load, a neutral placeholder
// of the same size shows instead of an empty gap (a person icon for round pictures such as avatars, a picture
// icon for everything else). Same placeholder as the website.
export default function SafeImage({ source, style, onError, ...rest }) {
  const uri = source && typeof source === 'object' ? source.uri : undefined;
  const remote = typeof uri === 'string' || (source && typeof source === 'object' && 'uri' in source);
  const [failed, setFailed] = useState(false);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => { setFailed(false); }, [uri]); // a new picture gets its own chance to load

  const missing = remote && (!uri || !String(uri).trim());
  if (!failed && !missing) {
    return <Image source={source} style={style} onError={(e) => { setFailed(true); if (onError) onError(e); }} {...rest} />;
  }

  const flat = StyleSheet.flatten(style) || {};
  const w = typeof flat.width === 'number' ? flat.width : box.width;
  const h = typeof flat.height === 'number' ? flat.height : box.height;
  const min = Math.min(w || 0, h || 0);
  const radius = typeof flat.borderRadius === 'number' ? flat.borderRadius : 0;
  const round = min > 0 && Math.abs((w || 0) - (h || 0)) < 4 && radius >= min * 0.4;
  const iconSize = Math.max(14, Math.min(48, Math.round((min || 60) * 0.4)));
  return (
    <View
      accessibilityLabel="Image not available"
      onLayout={(e) => setBox(e.nativeEvent.layout)}
      style={[style, { backgroundColor: colors.panelRaised, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }]}
    >
      <Glyph name={round ? 'user' : 'image'} size={iconSize} color={colors.textDim} />
    </View>
  );
}

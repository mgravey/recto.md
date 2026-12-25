import { sourceSerifUrl } from '@recto/export';
import '@fontsource/manrope/400.css';
import '@fontsource/manrope/600.css';
import '@fontsource/source-serif-4/400.css';
import '@fontsource/source-serif-4/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';

// The detached viewer mirrors document styles, including this shared PDF typeface.
const paperFont = document.createElement('style');
paperFont.textContent = `@font-face { font-family: 'Recto Paper Serif'; src: url("${sourceSerifUrl}") format('truetype'); font-display: swap; }`;
document.head.append(paperFont);

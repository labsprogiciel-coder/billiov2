// The fonts an invoice template can pick (FONT_FAMILIES in invoice-template.ts),
// self-hosted. Imported for its side effect by the pages that draw a template
// on screen, which are lazy routes, so these @font-face rules stay out of the
// entry CSS; a face's file is only fetched once text actually uses it.
// Plus Jakarta Sans, the fourth choice, is the UI font and loads in main.tsx.
// The PDF embeds its own copies (pdf-fonts.ts).
import '@fontsource/lora/400.css';
import '@fontsource/lora/500.css';
import '@fontsource/lora/600.css';
import '@fontsource/lora/400-italic.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';

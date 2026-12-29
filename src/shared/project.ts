import { version } from '../../package.json';

// The renderer cannot pass an arbitrary URL to the host. A release links to its own source.
export const sourceUrl = 'https://github.com/akazyp/BambuMan/tree/v' + version;

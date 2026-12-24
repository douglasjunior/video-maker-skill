// The native shorts: every .json of this folder. The glob is here, and not in src/, so that a new file is noticed:
// Free Motion only watches the folders of the files it has bundled.
import type {Project} from '../src/types';

export default import.meta.glob<{default: Project}>('./*.json', {eager: true});

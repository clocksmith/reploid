import type { AuxiliaryDetail, AuxiliaryPath } from '../chat/execution-policy.js';
export declare const SEARCH_DISCLOSURE_PROTOCOL: 'reploid.search-disclosure/v2';
export declare const BRAVE_SEARCH_ORIGIN: 'https://api.search.brave.com';
export declare function disclosureOrigin(value: string): string;
export declare function serverSearchPath(detail: AuxiliaryDetail, origins: {serverOrigin: string; searchOrigin: string}): AuxiliaryPath;
export declare const CONTRIBUTOR_SEARCH_ORIGINS: Readonly<{ 'google-browser': 'https://www.google.com'; bing: 'https://www.bing.com' }>;
export declare function contributorSearchPath(detail: AuxiliaryDetail & ({ operation: 'search' } | { operation: 'extract'; resourceOrigin: string }), options: {contributor: string; service: keyof typeof CONTRIBUTOR_SEARCH_ORIGINS}): AuxiliaryPath;

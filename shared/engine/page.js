/**
 * The build of the engine this page runs, chosen from its address and the choice saved in this browser. A page calls it
 * once, before its application loads, and names nothing of the engine itself. Another engine is a change to this line.
 */
export { acceptedDopplerBaseParameter as acceptedPageBuildParameter, chooseDopplerPageBuild as choosePageBuild,
  dopplerPageBase as pageBuildBase } from './doppler-page.js';

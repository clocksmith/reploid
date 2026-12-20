/** Browser and native hosts use the library's single device-lifetime owner. */
export { withDevice as withWorkDevice, getDeviceQueue as getWorkDeviceQueue }
  from '../../../packages/reploid/src/adapters/resident.js';

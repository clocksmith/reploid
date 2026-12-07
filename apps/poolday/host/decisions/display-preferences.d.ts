export const technicalDetailsPreference: {
  getState(): boolean;
  set(enabled: boolean): boolean;
  subscribe(listener: () => void): () => void;
};

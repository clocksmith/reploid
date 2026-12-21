// OWNER COPY PLACEHOLDER: replace before release.
// Every visible line about a page that asks a Node server (`?server=`, shared/capabilities/communication/chosen-server.js)
// instead of the network. The owner has not supplied this wording; it stays in this one block for review.
export const chosenServerCopy = {
  title: 'Answered by',
  network: 'The Reploid network',
  server: (origin: string) => `The server at ${origin}`,
  address: 'Server address',
  example: 'http://127.0.0.1:8000',
  useServer: 'Use this server',
  useNetwork: 'Use the network',
  networkOnly: 'This page asks a server. Contributing needs the network.',
} as const;

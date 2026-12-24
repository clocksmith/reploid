import { expect, it } from 'vitest';
import { askedWebSearch, webSearchTopic } from '../../packages/reploid/src/retrieval/index.js';

it.each([
  ['search the web for the latest news on nvda', 'the latest news on nvda'],
  ['search the web latest news on AMD', 'latest news on AMD'],
  ['Search the web: what is the current LTS version of Node.js?', 'what is the current LTS version of Node.js?'],
  ['Please search online for ferry times to Capri', 'ferry times to Capri'],
  ['can you look up on the internet who won the 2026 World Cup', null],
  ['could you search the internet and tell me the price of gold', 'the price of gold'],
  ['do a web search on tide tables', 'tide tables'],
  ['web search: tide tables', 'tide tables']
])('%s', (message, topic) => { expect(askedWebSearch(message)).toBe(topic); });

it.each(['What is the capital of France?', 'search the web', 'Search the web for ???', 'How do I search the web for images in Python?',
  'search the webpage for errors', "Search the web's history", 'Check the web server config below for mistakes: listen 80;',
  'check web accessibility of this HTML: <img>', 'look up web developer salaries in Texas', 'Look up internet explorer end of life date',
  'Check online banking terms I paste here: my account 123-456', 'do a web search engine comparison', 'search online-only stores', 'web search engines compared', '', null, `search the web for ${'x'.repeat(600)}`
])('is no request for a search with a topic: %s', message => { expect(askedWebSearch(message)).toBeNull(); });

it.each([
  ['search for Taco Bell news today', 'Taco Bell news today'],
  ['Please look up: ferry times to Capri', 'ferry times to Capri'],
  ['search for a hotel in Rome', 'a hotel in Rome'],
  ['can you search up who won the 2026 World Cup?', 'who won the 2026 World Cup?'],
  ...['What is the latest news on Tesla?', 'search for', 'look up tables versus dictionaries', 'look up to someone meaning', 'search forums for errors', 'search for text in vim', 'search for a value in Excel', 'look up function in Excel', 'look up for me the weather in Rome',
    'How do I search for text in vim?', 'search engines compared', ''].map(message => [message, message])
])('a search for "%s" looks up "%s"', (message, topic) => { expect(webSearchTopic(message)).toBe(topic); });

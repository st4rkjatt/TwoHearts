import { isAllowedSocketOrigin } from './socket-origin';

const LISTED = 'https://twohearts.example, https://admin.twohearts.example';

describe('socket origin', () => {
  it.each([
    ['a phone with no Origin', undefined, 'api.example', LISTED, true],
    ['a phone that names the API itself', 'https://api.example', 'api.example', LISTED, true],
    ['a phone on the local network', 'http://192.168.1.44:3000', '192.168.1.44:3000', LISTED, true],
    ['a listed website', 'https://admin.twohearts.example', 'api.example', LISTED, true],
    ['any website when everything is allowed', 'https://other.example', 'api.example', '*', true],
    ['an unknown website', 'https://evil.example', 'api.example', LISTED, false],
    ['a look-alike host', 'https://api.example.evil.example', 'api.example', LISTED, false],
    ['the same host on another port', 'http://api.example:8080', 'api.example', LISTED, false],
    ['an unreadable Origin', 'null', 'api.example', LISTED, false],
    ['an Origin without a Host to compare', 'https://api.example', undefined, LISTED, false],
  ])('%s', (_label, origin, host, allowed, expected) => {
    expect(isAllowedSocketOrigin(origin, host, allowed)).toBe(expected);
  });
});

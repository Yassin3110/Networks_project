const assert = require('assert');
const json = require('../protocols/json');
const pipe = require('../protocols/pipe');

const TEXTS = [
  'hello',
  'tea | coffee',
  'a || b |',
  'C:\\new\\folder',
  'typed \\n and \\t',
  'line 1\nline 2\nline 3',
  'tab\there',
  'مرحبا يا علي',
  '"quotes" \'single\' {braces} [brackets]',
  'ends with a backslash \\',
  '\\|',
];

let count = 0;

for (const protocol of [json, pipe]) {
  for (const text of TEXTS) {
    const privateMessage = { type: 'send', id: 'a1', from: 'ali', to: 'yassin', timestamp: 1765000000000, text: text };
    const groupMessage = { type: 'send', id: 'a2', from: 'ali', group: 'team4', timestamp: 1765000000000, text: text };

    for (const message of [privateMessage, groupMessage]) {
      const decoded = protocol.decode(protocol.encode(message));
      assert.deepStrictEqual(decoded, message, protocol.name + ' failed on: ' + JSON.stringify(text));
      count++;
    }
  }
}

for (const text of TEXTS) {
  const line = pipe.encode({ type: 'send', id: 'a1', from: 'ali', to: 'yassin', timestamp: 1, text: text });
  assert.ok(!line.includes('\n'), 'pipe output has a newline for: ' + JSON.stringify(text));
  count++;
}

const BAD_PIPE = [
  '',
  'send|a1|ali',
  'send|a1|ali|yassin||1|hi|extra',
  'send|a1|ali|yassin||1|bad\\',
  'send|a1|ali|yassin||1|bad \\x escape',
  'send|a1|ali|yassin||notanumber|hi',
];
for (const line of BAD_PIPE) {
  assert.strictEqual(pipe.decode(line), null, 'pipe should reject: ' + JSON.stringify(line));
  count++;
}

const BAD_JSON = ['', 'not json', '{"type":', '5', '[1,2]', 'null'];
for (const text of BAD_JSON) {
  assert.strictEqual(json.decode(text), null, 'json should reject: ' + JSON.stringify(text));
  count++;
}

console.log('all ' + count + ' tests passed');

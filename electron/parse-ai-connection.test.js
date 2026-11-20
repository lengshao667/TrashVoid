const test = require('node:test')
const assert = require('node:assert/strict')
const load = () => import('../src/utils/parse-ai-connection.mjs')

test('Parses a key or explicit connection fields without guessing a provider', async () => {
  const { parseAiConnection: parse } = await load()
  assert.deepEqual(parse('fixture-key'), { baseUrl: '', key: 'fixture-key', model: '' })
  assert.deepEqual(parse('{"base_url":"https://api.example.test/v1","api_key":"fixture-key","model":"example"}'), { baseUrl: 'https://api.example.test/v1', key: 'fixture-key', model: 'example' })
  assert.deepEqual(parse('BASE_URL=https://api.example.test/v1\nAPI_KEY=fixture-key\nMODEL=example'), { baseUrl: 'https://api.example.test/v1', key: 'fixture-key', model: 'example' })
  assert.deepEqual(parse('curl https://api.example.test/v1/chat/completions -H "Authorization: Bearer fixture-key"'), { baseUrl: 'https://api.example.test/v1/chat/completions', key: 'fixture-key', model: '' })
})

test('Rejects ambiguous or credential-bearing URLs and leaves incomplete inputs explicit', async () => {
  const { parseAiConnection: parse } = await load()
  assert.match(parse('https://one.test/v1 https://two.test/v1').error, /多个地址/)
  assert.match(parse('{"base_url":"https://user:secret@example.test/v1"}').error, /地址无效/)
  assert.match(parse('https://api.example.test/v1?key=secret').error, /地址无效/)
  assert.deepEqual(parse('https://api.example.test/v1'), { baseUrl: 'https://api.example.test/v1', key: '', model: '' })
})

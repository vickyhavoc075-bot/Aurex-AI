import test from 'node:test';
import assert from 'node:assert/strict';
import { readPreviewAccessConfig } from '../preview-security.js';

test('development and tests may omit the shared preview access gate',()=>{
  assert.deepEqual(readPreviewAccessConfig({nodeEnv:'test',username:'',password:''}),{accessUsername:'',accessPassword:'',accessGateEnabled:false});
});
test('production refuses to start without both preview credentials',()=>{
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'production',hosted:false,username:'',password:''}),/Production requires/);
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'development',hosted:true,username:'',password:''}),/Production requires/);
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'production',username:'preview',password:''}),/Set both/);
});
test('production refuses weak preview passwords',()=>{
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'production',username:'preview',password:'short'}),/at least 24 characters/);
});
test('production accepts a long password and development rejects partial credentials',()=>{
  assert.equal(readPreviewAccessConfig({nodeEnv:'production',username:'preview',password:'a'.repeat(24)}).accessGateEnabled,true);
  assert.throws(()=>readPreviewAccessConfig({nodeEnv:'development',username:'preview',password:''}),/Set both/);
});

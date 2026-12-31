import {test} from "node:test";
import assert from "node:assert/strict";
import {linkSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {runQualityTests} from "../lib/agents/qualityTests";

test("sandbox rejects invalid selections, missing locks and unsafe dependency sources before execution",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"quality-safe-"));
  const original=process.env.TACIT_QUALITY_RUNTIME;
  t.after(()=>{
    if(original===undefined) delete process.env.TACIT_QUALITY_RUNTIME;
    else process.env.TACIT_QUALITY_RUNTIME=original;
    rmSync(dir,{recursive:true,force:true});
  });
  writeFileSync(join(dir,"sample.test.cjs"),"require('node:test')('sample',()=>{})");
  process.env.TACIT_QUALITY_RUNTIME="invalid";
  await assert.rejects(runQualityTests(dir,["sample.test.cjs"]),/TACIT_QUALITY_RUNTIME/);
  delete process.env.TACIT_QUALITY_RUNTIME;
  await assert.rejects(runQualityTests(dir,["sample.test.cjs","sample.test.cjs","sample.test.cjs",
    "sample.test.cjs","sample.test.cjs","sample.test.cjs"]),/selection/);
  process.env.TACIT_QUALITY_RUNTIME="docker";
  await assert.rejects(runQualityTests(dir,["../outside.test.cjs"]),/selection/);
  const timeout=process.env.TACIT_SANDBOX_TIMEOUT_MS;
  try {
    for(const invalid of ["0","-1","90001","NaN","1.2"]){
      process.env.TACIT_SANDBOX_TIMEOUT_MS=invalid;
      await assert.rejects(runQualityTests(dir,["sample.test.cjs"]),/TACIT_SANDBOX_TIMEOUT_MS/);
    }
  } finally {
    if(timeout===undefined) delete process.env.TACIT_SANDBOX_TIMEOUT_MS;
    else process.env.TACIT_SANDBOX_TIMEOUT_MS=timeout;
  }
  writeFileSync(join(dir,"package.json"),JSON.stringify({workspaces:["packages/*"]}));
  await assert.rejects(runQualityTests(dir,["sample.test.cjs"]),/workspace/);
  writeFileSync(join(dir,"package.json"),JSON.stringify({dependencies:{example:"1"}}));
  await assert.rejects(runQualityTests(dir,["sample.test.cjs"]),/package-lock/);
  for(const resolved of ["file:../outside","https://example.org/a.tgz","https://registry.npmjs.org/example/-/example-1.0.0.tgz"]){
    writeFileSync(join(dir,"package-lock.json"),JSON.stringify({lockfileVersion:3,packages:{
      "":{dependencies:{example:"1"}},"node_modules/example":{version:"1.0.0",resolved}
    }}));
    await assert.rejects(runQualityTests(dir,["sample.test.cjs"]),/registry|integrity/);
  }
  linkSync(join(dir,"package.json"),join(dir,"alias"));
  await assert.rejects(runQualityTests(dir,["sample.test.cjs"]),/Unsupported package manifest/);
});

test("sandbox downloads only locked npm tarballs without credentials or redirects",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"quality-fetch-"));
  const original=process.env.TACIT_QUALITY_RUNTIME;
  t.after(()=>{
    if(original===undefined) delete process.env.TACIT_QUALITY_RUNTIME;
    else process.env.TACIT_QUALITY_RUNTIME=original;
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.TACIT_QUALITY_RUNTIME="docker";
  const resolved="https://registry.npmjs.org/example/-/example-1.0.0.tgz";
  const manifest={dependencies:{example:"1"}};
  writeFileSync(join(dir,"sample.test.js"),"");
  writeFileSync(join(dir,"package.json"),JSON.stringify(manifest));
  writeFileSync(join(dir,"package-lock.json"),JSON.stringify({lockfileVersion:3,packages:{
    "":manifest,"node_modules/example":{version:"1.0.0",resolved,integrity:"sha512-"+Buffer.alloc(64).toString("base64")}
  }}));
  const request=t.mock.method(globalThis,"fetch",async()=>Response.redirect("https://example.org/"));
  await assert.rejects(runQualityTests(dir,["sample.test.js"]),/registry download/);
  assert.equal(request.mock.callCount(),1);
  const [url,options]=request.mock.calls[0].arguments;
  assert.equal(url,resolved);
  assert.equal(options?.redirect,"error");
  assert.equal(options?.credentials,"omit");
});

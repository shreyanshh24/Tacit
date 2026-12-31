// Put the search model inside the build, so a hosted server never downloads it.
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {dirname} from "node:path";

const base="Xenova/all-MiniLM-L6-v2";
const files={
  "config.json":"7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7",
  "tokenizer.json":"da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
  "tokenizer_config.json":"9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "onnx/model_quantized.onnx":"afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
};
const hash=data=>createHash("sha256").update(data).digest("hex");
for(const [name,expected] of Object.entries(files)){
  const file=`models/${base}/${name}`;
  if(existsSync(file) && hash(readFileSync(file))===expected) continue;
  const response=await fetch(`https://huggingface.co/${base}/resolve/main/${name}`,{signal:AbortSignal.timeout(120_000)});
  if(!response.ok) throw Error("Could not download the search model: "+name);
  const data=Buffer.from(await response.arrayBuffer());
  if(hash(data)!==expected) throw Error("The search model changed upstream: "+name);
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,data);
}
console.log("Search model ready");

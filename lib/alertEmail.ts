/**
 * Tells the site's admin about a new request or question. It never throws. Optional: without RESEND_API_KEY
 * it still waits on the admin page. Resend's shared sender only
 * delivers to the address its own account was made with.
 */
export async function alertAdmin(from:{kind:"access"|"question";email:string;name:string;text:string},send:typeof fetch=fetch){
  const key=process.env.RESEND_API_KEY?.trim();
  const to=(process.env.TACIT_ADMIN_EMAILS ?? "").split(/[\s,]+/).filter(Boolean)[0];
  if(!key || !to) return false;
  const link=process.env.TACIT_ORIGIN || (process.env.VERCEL_PROJECT_PRODUCTION_URL && "https://"+process.env.VERCEL_PROJECT_PRODUCTION_URL) || "";
  const access=from.kind==="access";
  const response=await send("https://api.resend.com/emails",{
    method:"POST",signal:AbortSignal.timeout(10_000),
    headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
    // Plain text only, so nothing a stranger types can become a link or an image.
    body:JSON.stringify({from:process.env.TACIT_EMAIL_FROM || "Tacit <onboarding@resend.dev>",to:[to],reply_to:from.email,
      subject:access?`${from.name} wants to use Tacit`:`${from.name} asked a question about Tacit`,
      text:`${from.name} (${from.email}) ${access?"asked for access":"sent a question"}.\n\nThey wrote:\n${from.text}\n\n${access
        ?`Accept or decline: ${link}/admin`:"Reply to this email to answer them."}\n`}),
  }).catch(()=>null);
  if(!response?.ok) console.warn("[tacit] admin email failed:",response?.status ?? "no answer");
  return !!response?.ok;
}

/**
 * Tells the site's admin about a new request. Optional: without RESEND_API_KEY
 * the request still waits on the admin page. Resend's shared sender only
 * delivers to the address its own account was made with.
 */
export async function alertAdmin(person:{email:string;name:string;reason:string},send:typeof fetch=fetch){
  const key=process.env.RESEND_API_KEY?.trim();
  const to=(process.env.TACIT_ADMIN_EMAILS ?? "").split(/[\s,]+/).filter(Boolean)[0];
  if(!key || !to) return false;
  const link=process.env.TACIT_ORIGIN || (process.env.VERCEL_PROJECT_PRODUCTION_URL && "https://"+process.env.VERCEL_PROJECT_PRODUCTION_URL) || "";
  const response=await send("https://api.resend.com/emails",{
    method:"POST",signal:AbortSignal.timeout(10_000),
    headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
    // Plain text only, so nothing a stranger types can become a link or an image.
    body:JSON.stringify({from:process.env.TACIT_EMAIL_FROM || "Tacit <onboarding@resend.dev>",to:[to],reply_to:person.email,
      subject:`${person.name} wants to use Tacit`,
      text:`${person.name} (${person.email}) asked for access.\n\nThey wrote:\n${person.reason}\n\nAccept or decline: ${link}/admin\n`}),
  });
  if(!response.ok) throw Error("Email was not accepted: "+response.status);
  return true;
}

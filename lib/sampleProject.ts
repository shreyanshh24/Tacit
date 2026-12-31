// The shared sample. NimbusPay is a made-up company and nothing here is real.
// Its documents are in data/seed.json. These are the decisions and reviews.

export const SAMPLE_NAME="NimbusPay (sample)";

interface SampleDecision {
  title:string;decision:string;reasoning:string;outcome:string;
  alternatives:{option:string;why_rejected:string}[];
  people:{name:string;role_in_decision:string}[];
}

/** Keyed by the document each decision comes from. Other documents hold no decision. */
export const SAMPLE_DECISIONS:Record<string,SampleDecision>={
  "NIMBUSPAY-4412":{
    title:"Cancel the Partner Portal",
    decision:"Cancel the self-serve Partner Portal and onboard payment partners by hand in a small closed program.",
    reasoning:"No external partner shipped an integration in six months. The API caused two outages during partner testing, and upkeep took about a quarter of the integrations team's time.",
    outcome:"success",
    alternatives:[{option:"Fix API stability first and relaunch in Q4",why_rejected:"Partners wanted hands-on support, not self-serve"}],
    people:[{name:"Raj",role_in_decision:"VP Product"},{name:"Jane",role_in_decision:"Eng Lead"},{name:"Priya",role_in_decision:"Tech Lead"}]},
  "NIMBUSPAY-4520":{
    title:"All integrations use the async queue",
    decision:"Every new integration must go through the async queue. No code may wait on an outside service in a critical path.",
    reasoning:"Integrations were synchronous, so one slow partner caused timeouts across the whole system. A queue keeps partner delays away from customers and makes retries simple.",
    outcome:"success",
    alternatives:[{option:"Keep direct calls with an exception from Jane",why_rejected:"Allowed only when she approves it"}],
    people:[{name:"Jane",role_in_decision:"Eng Lead"}]},
  "NIMBUSPAY-4815":{
    title:"Stripe first, Razorpay as fallback",
    decision:"Use Stripe as the main payment processor and Razorpay as the fallback.",
    reasoning:"Getting to market quickly mattered more than cost. Stripe needed four weeks to integrate and had the strongest fraud detection.",
    outcome:"unknown",
    alternatives:[{option:"Razorpay as the main processor",why_rejected:"Half the price, but twice as long to integrate"},{option:"PayU",why_rejected:"Stable but dated, and six weeks to integrate"}],
    people:[{name:"Aditya",role_in_decision:"Finance"},{name:"Raj",role_in_decision:"VP Product"}]},
  "NIMBUSPAY-3101":{
    title:"Render the merchant dashboard on the server",
    decision:"Move the merchant dashboard to server-side rendering.",
    reasoning:"Merchants on slow connections waited more than four seconds for the dashboard to load.",
    outcome:"success",
    alternatives:[{option:"Split the code in the browser",why_rejected:"Only got the load time down to about 2.5 seconds"},{option:"Rewrite it in a lighter framework",why_rejected:"Too costly"}],
    people:[{name:"Priya",role_in_decision:"Tech Lead"},{name:"Jane",role_in_decision:"Approved it"}]},
  "slack-eng-2024-03-08":{
    title:"Three-day on-call rotations",
    decision:"Change on-call from weekly to three-day rotations, with a day off after weekend duty.",
    reasoning:"Weekly rotations were burning people out.",
    outcome:"unknown",alternatives:[],
    people:[{name:"Jane",role_in_decision:"Eng Lead"},{name:"Priya",role_in_decision:"Supported it"}]},
};

/** Finished reviews of invented pull requests. `ids` maps a source to its saved decision. */
export function sampleReviews(ids:Record<string,number>){
  const repo="nimbuspay/payments",config=(prNumber:number)=>({repo,prNumber,post:false});
  return [{
    name:"PR Quality",config:config(209),finishedAt:"2024-12-11 09:20:00",
    result:{title:"Show refund status on the merchant dashboard",provider:"Example",
      summary:"Adds refund status to the order page and renders it on the server, like the rest of the dashboard. It would help to add a test for an order with more than one refund.",
      decisionsChecked:2,conflicts:[]},
  },{
    name:"PR Quality",config:config(214),finishedAt:"2024-12-12 14:05:00",
    result:{title:"Calculate sales tax during checkout",provider:"Example",
      summary:"Adds sales tax to checkout by calling the tax service before each payment is confirmed.",
      decisionsChecked:3,
      conflicts:[{decisionId:ids["NIMBUSPAY-4520"],title:SAMPLE_DECISIONS["NIMBUSPAY-4520"].title,
        code:"Checkout waits for the tax service to answer before it takes the payment.",
        explanation:"The new code calls the tax service directly inside checkout and waits for the reply. The team decided that nothing in a critical path may wait on an outside service. The September outage had the same cause, when payments waited on a slow Stripe response. Send the tax request through the async queue instead."}],
      heldSuggestions:["Add a test for a tax service that never answers.","Round the tax once, at the end of the calculation."]},
  }];
}

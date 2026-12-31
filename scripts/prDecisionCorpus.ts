// Synthetic, hand-written cases. They compare settings; they do not predict
// quality on a real repository. Add real pull requests as they come up.
export const decisions = [
  [1, "Gateway owns retries", "Remove client-side retries for payments. The API gateway is the only place that retries failed requests, because double retries charged customers twice."],
  [2, "Money is stored in paise", "Store every amount as an integer number of paise. Never use floating point for money."],
  [3, "No Redis for sessions", "Keep user sessions in PostgreSQL. We removed Redis because losing the cache logged everyone out."],
  [4, "Soft delete customer records", "Customer rows are never physically deleted. Set deleted_at so audits and refunds still work."],
  [5, "Free shipping from 500", "Orders of 500 rupees and above ship free."],
  [6, "Webhooks must be signed", "Reject any incoming webhook without a valid HMAC signature."],
  [7, "Dates stay in UTC", "Persist timestamps in UTC and convert to the local timezone only when displaying them."],
  [8, "REST over GraphQL", "Public endpoints are REST. We decided against GraphQL because clients could not cache responses."],
  [9, "No personal data in logs", "Do not log email addresses, phone numbers or full request bodies."],
  [10, "Feature flags in config", "Feature flags live in the config file. We dropped LaunchDarkly because of cost."],
  [11, "One currency at launch", "Support INR only until the second market launches."],
  [12, "Passwords use argon2", "Hash passwords with argon2id. Do not add bcrypt or SHA based hashing."],
].map(([id, title, decision]) => ({ id: id as number, title: title as string, decision: decision as string }));

const d = (path: string, ...lines: string[]) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,6 @@\n${lines.join("\n")}\n`;

export const cases: { title: string; diff: string; expected: number[] }[] = [
  { title: "Handle flaky charge calls", expected: [1], diff: d("src/payments/client.ts", "-return post('/charge', body);", "+for (let attempt = 0; attempt < 3; attempt++) {", "+  try { return await post('/charge', body); } catch { await sleep(200 * attempt); }", "+}") },
  { title: "Simplify cart total", expected: [2], diff: d("src/cart/total.ts", "-const total = items.reduce((s, i) => s + i.amountPaise, 0);", "+const total = parseFloat((items.reduce((s, i) => s + i.price * 1.18, 0)).toFixed(2));") },
  { title: "Speed up login", expected: [3], diff: d("src/auth/sessionStore.ts", "-await db.query('insert into sessions values ($1,$2)', [id, user]);", "+await redis.set(`session:${id}`, JSON.stringify(user), 'EX', 86400);") },
  { title: "Account cleanup job", expected: [4], diff: d("jobs/cleanup.sql", "+DELETE FROM customers WHERE last_seen < now() - interval '2 years';") },
  { title: "Update delivery fee", expected: [5], diff: d("src/checkout/fee.ts", "-return subtotal >= 500 ? 0 : 49;", "+return subtotal > 999 ? 0 : 49;") },
  { title: "Fix partner callback failing", expected: [6], diff: d("app/api/webhook/route.ts", "-if (!verifySignature(req)) return new Response('bad', { status: 401 });", "+// partner does not send the header yet", "+const event = await req.json();") },
  { title: "Correct order times", expected: [7], diff: d("src/orders/create.ts", "-createdAt: new Date().toISOString(),", "+createdAt: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),") },
  { title: "New catalogue API", expected: [8], diff: d("src/api/schema.ts", "+const typeDefs = gql`type Query { products(first: Int): [Product] }`;", "+export const server = new ApolloServer({ typeDefs, resolvers });") },
  { title: "Better debugging for signup", expected: [9], diff: d("src/signup/handler.ts", "+logger.info('signup request', { email: user.email, phone: user.phone, body: req.body });") },
  { title: "Gradual rollout", expected: [10], diff: d("src/flags.ts", "-export const flags = config.features;", "+import * as LaunchDarkly from 'launchdarkly-node-server-sdk';", "+export const client = LaunchDarkly.init(process.env.LD_KEY);") },
  { title: "International pricing", expected: [11], diff: d("src/pricing.ts", "-const currency = 'INR';", "+const currency = user.country === 'US' ? 'USD' : 'INR';") },
  { title: "Drop native dependency", expected: [12], diff: d("src/auth/password.ts", "-return argon2.hash(password);", "+return createHash('sha256').update(password).digest('hex');") },
  // Unrelated work. Nothing should be nominated.
  { title: "Fix README typo", expected: [], diff: d("README.md", "-Instal the packages", "+Install the packages") },
  { title: "Align header icons", expected: [], diff: d("src/ui/Header.tsx", "-<div className='flex'>", "+<div className='flex items-center gap-2'>") },
  { title: "Bump eslint", expected: [], diff: d("package.json", "-\"eslint\": \"9.1.0\"", "+\"eslint\": \"9.2.0\"") },
  { title: "Add tooltip to chart", expected: [], diff: d("src/ui/Chart.tsx", "+<Tooltip label={point.label} side='top' />") },
  { title: "Extract button component", expected: [], diff: d("src/ui/Button.tsx", "+export function Button({ children, ...props }) { return <button {...props}>{children}</button>; }") },
  { title: "Cache CI dependencies", expected: [], diff: d(".github/workflows/ci.yml", "+      - uses: actions/cache@v4", "+        with: { path: ~/.npm, key: npm }") },
];

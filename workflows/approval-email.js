// Runs in n8n's code runner. Turns the facts from "Prepare the approval" into the manager's email.
const a = $input.first().json;
const text = [
  `${a.customer} asks for a refund of ${a.amount}.`,
  '',
  `Order: ${a.orderId}`,
  `Items: ${a.items.join(', ')}`,
  `Why you are asked: ${a.why}`,
  '',
  'Open this page to approve or decline. Opening it does not decide anything:',
  a.link,
  '',
  `The link works once, until ${new Date(a.expiresAt).toUTCString()}. Without an answer, no refund is made.`,
].join('\n');
return [{ json: { to: a.to, subject: `Refund ${a.amount} for ${a.customer}?`, text, waitUntil: a.waitUntil } }];

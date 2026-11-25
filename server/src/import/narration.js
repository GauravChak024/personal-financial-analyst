// Pulls the channel, counterparty, UPI id and reference out of a bank narration.

const VPA = /^[\w.-]+@[a-z][\w.-]*$/i;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const MARKERS = /^(DR|CR|P2A|P2M|P2P|NEFT|IMPS|RTGS|UPI)$/i;

const RULES = [
  ['UPI', /^UPI[-/]/i],
  ['NEFT', /^NEFT\b/i],
  ['IMPS', /^IMPS\b/i],
  ['RTGS', /^RTGS\b/i],
  ['AUTOPAY', /\bAUTOPAY\b|^PAYMENT RECEIVED\b/i],
  ['NACH', /^(N?ACH|ECS)\b/i],
  ['ATM', /^(ATM|NWD|CASH WDL)\b|\bATM WDL\b/i],
  ['INTEREST', /\bINT\.?\s?PD\b|\bINTEREST\b/i],
  ['NETBANKING', /^(BILLDESK|BIL\/|BPAY|NETBANKING|IB BILLPAY)\b/i],
  ['TRANSFER', /^(TRANSFER (TO|FROM)|TO TRANSFER|BY TRANSFER|TRF)\b/i],
  ['CARD', /^(POS|ECOM|VPS|IPS)\b/i],
];

/** → { channel, counterparty, upi_handle, ref } (each null when not found). */
export function parseNarration(narration, { accountType = 'savings' } = {}) {
  const n = String(narration ?? '').trim();
  const channel = RULES.find(([, re]) => re.test(n))?.[0] ?? (accountType === 'credit_card' ? 'CARD' : 'OTHER');
  const out = { channel, counterparty: null, upi_handle: null, ref: null };
  const parts = splitParts(n);

  switch (channel) {
    case 'UPI': {
      out.upi_handle = parts.find((p) => VPA.test(p)) ?? null;
      out.ref = parts.find((p) => /^\d{12}$/.test(p)) ?? null;
      out.counterparty = parts.slice(1).find((p) => p && !MARKERS.test(p) && !/^\d+$/.test(p) && p !== out.upi_handle) ?? null;
      break;
    }
    case 'NEFT': case 'IMPS': case 'RTGS': {
      const rest = parts.slice(1).filter((p) => !IFSC.test(p));
      out.counterparty = rest.find((p) => p && !MARKERS.test(p) && !/^[A-Z]?\d+$/.test(p)) ?? null;
      out.ref = rest.find((p) => /^\d{9,}$/.test(p)) ?? rest.findLast((p) => /^[A-Z]{0,4}\d{6,}$/.test(p)) ?? null;
      break;
    }
    case 'NACH': {
      out.counterparty = parts[1] || null;
      const last = parts.at(-1) ?? '';
      out.ref = parts.length > 2 ? (last.match(/([A-Z]*\d{4,})$/)?.[1] ?? null) : null;
      break;
    }
    case 'ATM':
      out.ref = parts.find((p) => /^[A-Z0-9]*\d{3,}[A-Z0-9]*$/.test(p) && /[A-Z]/.test(p)) ?? null;
      break;
    case 'NETBANKING':
      out.counterparty = parts[1] || null;
      out.ref = (parts.at(-1) ?? '').match(/\b([A-Z]*\d{5,})$/)?.[1] ?? null;
      break;
    case 'TRANSFER':
      out.counterparty = n.replace(RULES.find(([c]) => c === 'TRANSFER')[1], '').trim() || null;
      break;
    default:
      break;
  }
  if (out.counterparty) out.counterparty = out.counterparty.slice(0, 120);
  return out;
}

/** Split on "/" when it follows the channel ("UPI/…"), otherwise on "-" ("UPI-…"). */
function splitParts(n) {
  const slash = n.indexOf('/'), dash = n.indexOf('-');
  const sep = slash >= 0 && (dash < 0 || slash < dash) ? '/' : '-';
  return n.split(sep).map((p) => p.trim());
}

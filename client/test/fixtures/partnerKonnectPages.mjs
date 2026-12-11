// Made-up PartnerKonnect pages, built to the structure the real site has been seen to
// have (an ASP.NET WebForms site written for Internet Explorer 8: layout tables around
// everything, `ctl00_cph_body_…` ids, read-only input boxes in amount cells). EVERY
// customer, document number, delivery number and amount here is invented.
//
// Used by the reader's unit tests (client/test/partnerkonnect-reader.test.mjs) and served
// by the on-device test's fake site (e2e/appium/fixtures/partnerkonnect-site.mjs).

export const INVENTED_CUSTOMER = 'SAMPLE STORE TRADING (TEST)';
export const INVENTED_CUSTOMER_NO = '7000999';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function frame(title, body) {
  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${esc(title)}</title>
<meta http-equiv="X-UA-Compatible" content="IE=8" />
<meta name="viewport" content="width=device-width" />
<style>body{font-family:Tahoma,Arial;font-size:11px} td,th{border:1px solid #999;padding:2px 4px}
.ro{border:0;background:transparent;text-align:right;width:80px}</style></head>
<body><form name="aspnetForm" method="post" id="aspnetForm">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="/wEPDwUKMTIzNDU2Nzg5MA9kFgJmD2QWAgIDD2QWAgIBD2QWAgIBDxYCHgRUZXh0BRBTQU1QTEU=" />
<table id="ctl00_tblLayout" width="100%"><tr><td>
<table id="ctl00_tblHeader" width="100%"><tr><td><b>Partner KOnnect</b> · ${esc(INVENTED_CUSTOMER)}</td>
<td><a href="#">Home</a> <a href="#">Payment</a> <a href="#">Offsetting Summary</a> <a href="#">Logout</a></td></tr></table>
</td></tr><tr><td>
${body}
</td></tr></table></form></body></html>`;
}

/** The sign-in page: USER ID, PASSWORD, Submit, and a notice about password rules. */
export function loginPage({ message = '', action = 'login.aspx' } = {}) {
  return `<!DOCTYPE html><html><head><title>Partner KOnnect</title><meta name="viewport" content="width=device-width" />
<style>body{font-family:Tahoma,Arial;font-size:14px} input{font-size:16px;padding:6px;margin:4px 0}</style></head>
<body><form name="form1" method="post" action="${esc(action)}" id="form1">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="/wEPDwULLTEyMzQ1Njc4OTBkZA==" />
<table id="tblLogin"><tr><td colspan="2"><b>Partner KOnnect</b></td></tr>
<tr><td>USER ID</td><td><input name="txtUserID" type="text" id="txtUserID" /></td></tr>
<tr><td>PASSWORD</td><td><input name="txtPassword" type="password" id="txtPassword" /></td></tr>
<tr><td></td><td><input type="submit" name="btnSubmit" value="Submit" id="btnSubmit" /></td></tr>
${message ? `<tr><td colspan="2"><span id="lblMessage" style="color:red">${esc(message)}</span></td></tr>` : ''}
</table>
<div id="divAnnouncement"><b>ANNOUNCEMENT:</b> Passwords must be at least 8 characters and are changed every 90 days.</div>
</form></body></html>`;
}

export function sessionExpiredPage() {
  return frame('Session Expired', '<p>Your session has expired. Please <a href="#">log in</a> again.</p>');
}

export function homePage() {
  return frame('Partner KOnnect - Home', `<p>Welcome, ${esc(INVENTED_CUSTOMER)}.</p>`);
}

export function changePasswordPage() {
  return frame('Change Password', `<p>Your password has expired. Please change it.</p>
<table><tr><td>Old Password</td><td><input type="password" /></td></tr>
<tr><td>New Password</td><td><input type="password" /></td></tr></table>`);
}

// ── The Payment page: a payment entry form, then the Statement of Account ──────

const DEFAULT_HEADERS = ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
  'Invoice Amount', 'Amount Paid', 'Offsetting Amount', 'Open Amount', 'Payment Amount'];

// Amount cells hold a read-only box whose value is the figure, the way PartnerKonnect
// draws them; `boxes: false` draws plain text instead.
function amountCell(v, boxes, name) {
  return boxes
    ? `<td align="right"><input name="${name}" type="text" value="${esc(v)}" readonly="readonly" class="ro" /></td>`
    : `<td align="right">${esc(v)}</td>`;
}

/**
 * @param {object} o
 * @param {string} o.asOf       mm/dd/yy
 * @param {object[]} o.rows     { kind: 'document'|'net', doc_date, document_no, ... }
 * @param {string[]} [o.headers]
 * @param {boolean} [o.boxes]   amount cells as read-only input boxes (default true)
 * @param {object} [o.totals]   the totals row's figures
 * @param {number} [o.pages]    pager pages drawn (1 draws none)
 */
export function paymentPage({ asOf, rows, headers = DEFAULT_HEADERS, boxes = true, totals = null, checked = [], pages = 1 }) {
  const body = rows.map((r, i) => {
    const n = `ctl00$cph_body$gvSOA$ctl${String(i + 2).padStart(2, '0')}`;
    const check = r.kind === 'net'
      ? '<td></td>'
      : `<td><input id="${n}_chk" type="checkbox" name="${n}$chk"${checked.includes(i) ? ' checked="checked"' : ''} /></td>`;
    return `<tr>${check}<td>${esc(r.doc_date || '')}</td><td>${esc(r.document_no || '')}</td><td>${esc(r.reference_no || '')}</td>
<td>${esc(r.assignment_no || '')}</td><td>${esc(r.due_date || '')}</td>
${amountCell(r.invoice_amount ?? '', boxes, `${n}$txtInv`)}${amountCell(r.amount_paid ?? '', boxes, `${n}$txtPaid`)}
${amountCell(r.offsetting_amount ?? '', boxes, `${n}$txtOff`)}${amountCell(r.open_amount ?? '', boxes, `${n}$txtOpen`)}
<td>${r.kind === 'net' ? '' : `<input name="${n}$txtPay" type="text" value="${esc(r.payment_amount ?? '.00')}" />`}</td></tr>`;
  }).join('\n');
  const total = totals ? `<tr><td colspan="6" align="right"><b>TOTAL</b></td>
${amountCell(totals.invoice_amount, false)}${amountCell(totals.amount_paid, false)}${amountCell(totals.offsetting_amount, false)}
${amountCell(totals.open_amount, false)}${amountCell(totals.payment_amount || '.00', false)}</tr>` : '';
  const pager = pages > 1
    ? `<tr><td colspan="${headers.length + 1}"><table><tr><td><span>1</span></td>${Array.from({ length: pages - 1 }, (_, i) =>
      `<td><a href="javascript:__doPostBack('ctl00$cph_body$gvSOA','Page$${i + 2}')">${i + 2}</a></td>`).join('')}</tr></table></td></tr>`
    : '';
  return frame('Partner KOnnect - Payment', `
<table id="ctl00_cph_body_tblPayment"><tr><td>Payment Mode</td><td><select name="ctl00$cph_body$ddlMode"><option>Bank</option></select></td></tr>
<tr><td>Bank</td><td><input name="ctl00$cph_body$txtBank" type="text" /></td></tr>
<tr><td>Amount</td><td><input name="ctl00$cph_body$txtAmount" type="text" value=".00" /></td></tr>
<tr><td></td><td><input type="submit" name="ctl00$cph_body$btnSave" value="Save Payment" /></td></tr></table>
<p><span id="ctl00_cph_body_lblSOA">Statement of Account as of ${esc(asOf)}</span></p>
<table id="ctl00_cph_body_gvSOA" cellspacing="0" border="1">
<tr><th><input id="ctl00_cph_body_gvSOA_chkAll" type="checkbox" /></th>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>
${body}
${total}
${pager}
</table>`);
}

// ── The Offsetting Summary ─────────────────────────────────────────────────────

/**
 * @param {object[]} records  { status_date, date_adjusted, adjustment_no, status, clearing_document_no, ara_remarks }
 * @param {number} total      "Total Records: N"
 * @param {number} [pages]    pager pages drawn (1 draws none)
 */
export function offsettingPage({ records, total = records.length, pages = 1 }) {
  const rows = records.map((r, i) => `<tr><td><input id="ctl00_cph_body_gvOffset_ctl${String(i + 2).padStart(2, '0')}_chk" type="checkbox" /></td>
<td>${esc(r.status_date)}</td><td>${esc(r.date_adjusted || '')}</td>
<td><a href="javascript:__doPostBack('ctl00$cph_body$gvOffset','Select$${i}')">${esc(r.adjustment_no)}</a></td>
<td>${esc(r.status)}</td><td>${esc(r.clearing_document_no || '')}</td><td>${esc(r.ara_remarks || '')}</td></tr>`).join('\n');
  const pager = pages > 1
    ? `<tr><td colspan="7"><table><tr><td><span>1</span></td>${Array.from({ length: pages - 1 }, (_, i) =>
      `<td><a href="javascript:__doPostBack('ctl00$cph_body$gvOffset','Page$${i + 2}')">${i + 2}</a></td>`).join('')}</tr></table></td></tr>`
    : '';
  return frame('Partner KOnnect - Offsetting Summary', `
<table><tr><td>Date From</td><td><input name="ctl00$cph_body$txtFrom" type="text" value="11/01/26" /></td>
<td>Date To</td><td><input name="ctl00$cph_body$txtTo" type="text" value="11/30/26" /></td>
<td><input type="submit" name="ctl00$cph_body$btnSearch" value="Search" /></td></tr></table>
<table id="ctl00_cph_body_gvOffset" cellspacing="0" border="1">
<tr><th>&nbsp;</th><th>Status Date</th><th>Date Adjusted</th><th>Adjustment No</th><th>Status</th><th>Clearing Document No.</th><th>ARA Remarks</th></tr>
${rows}
${pager}
</table>
<p>Total Records: ${total}</p>
<input type="submit" name="ctl00$cph_body$btnCancel" value="Cancel Offsetting" />
<input type="submit" name="ctl00$cph_body$btnPrint" value="Print Adjustment Slip" />`);
}

// ── An invented account's statement ───────────────────────────────────────────

/** A normal statement: three SIV lines, a delivery with a separate credit line and its
 *  net, a late-payment penalty, an incentive credit, a payment, and a remainder left by
 *  an offset (its document named in the Offsetting Summary's ARA Remarks). */
export const SAMPLE_ROWS = [
  { doc_date: '11/03/26', document_no: '5190000101', reference_no: '9190000101', assignment_no: '0819000101',
    due_date: '12/03/26', invoice_amount: '48,250.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '48,250.00' },
  { doc_date: '11/07/26', document_no: '5190000102', reference_no: '9190000102', assignment_no: '0819000102',
    due_date: '12/07/26', invoice_amount: '31,780.50', amount_paid: '10,000.00', offsetting_amount: '.00', open_amount: '21,780.50' },
  { doc_date: '11/10/26', document_no: '5190000103', reference_no: '9190000103', assignment_no: '0819000103',
    due_date: '12/10/26', invoice_amount: '22,400.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '22,400.00' },
  { doc_date: '11/10/26', document_no: '6190000103', reference_no: '9190000103', assignment_no: '0819000103',
    due_date: '12/10/26', invoice_amount: '-1,920.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '-1,920.00' },
  { kind: 'net', doc_date: '', document_no: '', reference_no: '', assignment_no: '0819000103', due_date: '',
    invoice_amount: '20,480.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '20,480.00' },
  { doc_date: '11/15/26', document_no: '1890000201', reference_no: 'LPP2610', assignment_no: 'LPP_2610_GT',
    due_date: '11/30/26', invoice_amount: '412.35', amount_paid: '.00', offsetting_amount: '.00', open_amount: '412.35' },
  { doc_date: '11/20/26', document_no: '1890000202', reference_no: 'VIP2610', assignment_no: '2610 VIP',
    due_date: '11/20/26', invoice_amount: '-2,500.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '-2,500.00' },
  { doc_date: '11/21/26', document_no: '1490000301', reference_no: 'PAY1121', assignment_no: INVENTED_CUSTOMER_NO,
    due_date: '11/21/26', invoice_amount: '-15,000.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '-15,000.00' },
  { doc_date: '10/28/26', document_no: '0590000099', reference_no: '9190000099', assignment_no: '0819000099',
    due_date: '11/27/26', invoice_amount: '7,315.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '7,315.00' },
];

export const SAMPLE_TOTALS = {
  invoice_amount: '90,725.35', amount_paid: '10,000.00', offsetting_amount: '.00', open_amount: '80,725.35',
};

export const SAMPLE_OFFSETS = [
  { status_date: '11/26/26', date_adjusted: '11/27/26', adjustment_no: 'ADJ2600011', status: 'Approved',
    clearing_document_no: '1590000011', ara_remarks: '590000099' },
  { status_date: '11/29/26', date_adjusted: '', adjustment_no: 'ADJ2600012', status: 'For Approval',
    clearing_document_no: '', ara_remarks: '' },
  { status_date: '11/30/26', date_adjusted: '', adjustment_no: 'ADJ2600013', status: 'Cancelled',
    clearing_document_no: '', ara_remarks: '' },
];

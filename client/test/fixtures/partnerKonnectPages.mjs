// Made-up PartnerKonnect pages, copying the real site's structure where the app depends
// on it (an ASP.NET WebForms site written for Internet Explorer 8; the statement and the
// Offsetting Summary were looked at signed in, and are copied below wrapper for wrapper:
// header-only tables, rows in a separate table, disabled and hidden boxes in cells, the
// pager and the "Total Records" line). EVERY customer, document number, delivery number,
// date and amount here is invented.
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

/** The sign-in page: USER ID, PASSWORD, its Submit (an image button, as on the real
 *  page), and a notice about password rules. */
export function loginPage({ message = '', action = 'login.aspx' } = {}) {
  return `<!DOCTYPE html><html><head><title>Partner KOnnect</title><meta name="viewport" content="width=device-width" />
<style>body{font-family:Tahoma,Arial;font-size:14px} input{font-size:16px;padding:6px;margin:4px 0}</style></head>
<body><form name="form1" method="post" action="${esc(action)}" id="form1">
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="/wEPDwULLTEyMzQ1Njc4OTBkZA==" />
<table id="tblLogin"><tr><td colspan="2"><b>Partner KOnnect</b></td></tr>
<tr><td>USER ID</td><td><input name="txtUserID" type="text" id="txtUserID" /></td></tr>
<tr><td>PASSWORD</td><td><input name="txtPassword" type="password" id="txtPassword" /></td></tr>
<tr><td></td><td><input type="image" name="btnSubmit" id="btnSubmit" src="images/icons/Login_btn.png" alt="Submit" style="height:40px;width:101px;" /></td></tr>
${message ? `<tr><td colspan="2"><span id="lblMessage" style="color:red">${esc(message)}</span></td></tr>` : ''}
</table>
<div id="divAnnouncement"><b>ANNOUNCEMENT:</b> Passwords must be at least 8 characters and are changed every 90 days.</div>
</form></body></html>`;
}

export function sessionExpiredPage() {
  return frame('Session Expired', '<p>Your session has expired. Please <a href="#">log in</a> again.</p>');
}

/**
 * The portal home a sign-in lands on (on the sign-in origin). Its "View Invoices & Make
 * Payments" link, to /arssc_new/Default.aspx with the session's own query, is the only
 * way into the statement's part of the site. `signOut: 'postback'` makes its "Log out"
 * an ASP.NET postback link (a form submitted by script) instead of a plain link.
 */
export function portalHomePage({ entryHref, signOut = 'link' }) {
  const logout = signOut === 'postback' ? "javascript:__doPostBack('ctl00$lnkLogout','')" : 'Logout.aspx';
  return frame('Partner KOnnect', `<p>Welcome, ${esc(INVENTED_CUSTOMER)}.</p>
<table><tr><td><a href="Default.aspx">Home</a></td><td><a href="EditProfile.aspx">Edit Profile</a></td>
<td><a href="cp.aspx">Change Password</a></td><td><a href="${esc(logout)}">Log out</a></td></tr>
<tr><td colspan="4"><a href="${esc(entryHref)}"><img src="images/icons/View Invoices &amp;   Make Payments  .png" alt="View Invoices &amp; Make Payments"></a></td></tr></table>`);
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
//
// Laid out the way the real page is (its markup was looked at signed in; every value
// here is invented): the "Statement of Account as of" line with the date in its own
// span after a line break; a header-only table; the rows in a SEPARATE table inside a
// scrolling box, with the same eleven columns; the totals in a third table with
// different columns; then "Page [box] of N", the << and >> buttons (disabled on a
// one-page statement) and "Total Records: N", which counts every row of the rows table.
// Each document row's checkbox is disabled (locked) as it was on the page looked at, drawn
// the way ASP.NET draws a disabled checkbox: <span disabled><input disabled></span>.
// `unlocked` draws the given rows' checkboxes as ASP.NET draws an enabled one (no span,
// no disabled) — a made-up row still available to tick. The Invoice Amount cell shows the
// figure in a span beside a hidden (display: none) box holding it unformatted; Amount Paid,
// Offsetting Amount and Open Amount are disabled boxes; Payment Amount is a span. A
// delivery with a separate credit line is a group row first (an expand button, no
// checkbox, the first member's Document No.) and then its member rows, hidden until
// expanded.

const DEFAULT_HEADERS = ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
  'Invoice Amount', 'Amount Paid', 'Offsetting Amount ', 'Open Amount', 'Payment Amount'];

const COLGROUP = `<colgroup>
                <col width="2%">
                <col width="8%">
                <col width="9%">
                <col width="9%">
                <col width="9%">
                <col width="8%">
                <col width="9%">
                <col width="12%">
                <col width="12%">
                <col width="12%">
                <col width="10%">
            </colgroup>`;

const unformatted = (v) => String(v).replace(/,/g, '').replace(/^(-?)\./, '$10.').replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');

// A box cell, as the real page draws it (`boxes: false` draws plain text instead).
function boxCell(v, boxes, name, { lead = false } = {}) {
  const id = name.replace(/\$/g, '_');
  return boxes
    ? `<td align="center">${lead ? '\n                                    &nbsp;' : ''}
                       <input name="${name}" type="text" value="${esc(v)}" id="${id}" disabled="disabled" class="controls_txtbox_label" style="width:100px;">
                                </td>`
    : `<td align="center">${esc(v)}</td>`;
}

function statementRow(r, i, { boxes, checked, unlocked }) {
  const n = `ctl00$cph_body$rpt_dtl$ctl${String(i + 1).padStart(2, '0')}`;
  const id = n.replace(/\$/g, '_');
  const cls = r.kind === 'net' ? 'alternate_row' : r.expand ? 'expand_row' : (i % 2 ? 'alternate_row' : 'normal_row');
  const style = r.expand ? ' style="display: none;"' : '';
  const first = r.kind === 'net'
    ? `<td align="center">
                                    <input type="image" name="${n}$img_expand" id="${id}_img_expand" src="images/plus.gif" style="border-width:0px;">
                                    <input type="hidden" name="${n}$hf_GrpFlag" id="${id}_hf_GrpFlag" value="H">
                                </td>`
    : `<td align="center">
                                    ${unlocked
    ? `<input id="${id}_cbx_check" type="checkbox" name="${n}$cbx_check"${checked ? ' checked="checked"' : ''} onclick="chk_onClick(this);">`
    : `<span disabled="disabled"><input id="${id}_cbx_check" type="checkbox" name="${n}$cbx_check"${checked ? ' checked="checked"' : ''} disabled="disabled" onclick="chk_onClick(this);"></span>`}
                                    <!--begin expand-->
                                    ${r.expand ? '<input type="hidden" name="' + n + '$hf_GrpFlag" id="' + id + '_hf_GrpFlag" value="D">' : ''}
                                    <input type="hidden" name="${n}$hf_txtType" id="${id}_hf_txtType" value="INV">
                                    <!--end expand-->
                                    <input type="hidden" name="${n}$hf_id" id="${id}_hf_id" value="${100 + i}">
                                </td>`;
  const invoice = boxes
    ? `<td align="right">
                                    <span id="${id}_lbl_InvoiceAmount">${esc(r.invoice_amount ?? '')}</span>&nbsp;
                        <input name="${n}$txt_InvoiceAmount" type="text" value="${esc(unformatted(r.invoice_amount ?? ''))}" id="${id}_txt_InvoiceAmount" style="width:1px;display: none;">
                                    <input type="hidden" name="${n}$hf_trans_inv" id="${id}_hf_trans_inv" value="0">
                                    <input type="hidden" name="${n}$hf_open_amt" id="${id}_hf_open_amt" value="${esc(unformatted(r.open_amount ?? ''))}">
                                </td>`
    : `<td align="right">${esc(r.invoice_amount ?? '')}</td>`;
  return `
                            <tr id="${id}_rpt_dtl_TR" class="${cls}"${style}>
		${first}
		<td align="center">
                                    <span id="${id}_lbl_InvoiceDate">${esc(r.doc_date || '')}</span>
                                    <span id="${id}_lbl_bankRefNo"></span>
                                </td>
		<td align="center">
                                    <span id="${id}_lbl_CreditInv">${esc(r.document_no || '')}</span>
                                </td>
		<td align="center">
                                    <span id="${id}_lblReferenceNo">${esc(r.reference_no || '')}</span>
                                </td>
		<td align="center">
                                    <span id="${id}_lbl_InvoiceNo">${esc(r.assignment_no || '')}</span>
                                </td>
		<td align="center">
                                    <span id="${id}_lbl_DueDate">${esc(r.due_date || '')}</span>
                                </td>
		${invoice}
		${boxCell(r.amount_paid ?? '', boxes, `${n}$txt_AmountPAid`)}
		${boxCell(r.offsetting_amount ?? '', boxes, `${n}$txt_AmountAdjusted`)}
		${boxCell(r.open_amount ?? '', boxes, `${n}$txt_openamt_dyn`, { lead: true })}
		<td align="right">
                                    <span id="${id}_lbl_Pdamt">${esc(r.payment_amount ?? '0.00')}</span>
                                    &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
                                </td>
	</tr>`;
}

// "Page [box] of N", << and >> (pressable only when there is another page), and the
// count of the list's rows — the same block on both pages.
function pagerBlock({ pages, total, cols }) {
  const more = pages > 1;
  return `<table width="100%">
                    <tbody><tr>
                        <td style="width: 40%"></td>
                        <td align="left" class="style1">
                            <span id="ctl00_cph_body_Label26">Page </span>
                            <input name="ctl00$cph_body$txt_page_no" type="text" value="1" maxlength="8" id="ctl00_cph_body_txt_page_no" class="controls" style="height:15px;width:25px;">
                            <span id="ctl00_cph_body_Label30">of </span>
                            <span id="ctl00_cph_body_lbl_tot_page">${pages}</span>
                            &nbsp;
                             <input type="submit" name="ctl00$cph_body$btn_go_page" value="Go" id="ctl00_cph_body_btn_go_page"${more ? '' : ' disabled="disabled"'}>
                                <input type="submit" name="ctl00$cph_body$btn_prev" value="&lt;&lt;" id="ctl00_cph_body_btn_prev" disabled="disabled" class="next_button">
                            &nbsp;&nbsp;
                                <input type="submit" name="ctl00$cph_body$btn_next" value="&gt;&gt;" id="ctl00_cph_body_btn_next"${more ? '' : ' disabled="disabled"'} class="next_button">
                        </td>
                    </tr>
                    <tr>
                        <td colspan="${cols}" align="left">
                            <span id="ctl00_cph_body_Label31" class="td_texts">Total Records: </span>
                            <span id="ctl00_cph_body_lbl_tot">${total}</span>
                        </td>
                    </tr>
                </tbody></table>`;
}

/**
 * @param {object} o
 * @param {string} o.asOf       mm/dd/yy
 * @param {object[]} o.rows     { kind: 'document'|'net', expand?, doc_date, document_no, ... }
 * @param {string[]} [o.headers]
 * @param {boolean} [o.boxes]   amount cells as disabled boxes, the real way (default true)
 * @param {object} [o.totals]   the totals table's figures
 * @param {number} [o.pages]    "Page 1 of N"; more than 1 makes >> pressable
 * @param {number} [o.total]    "Total Records: N" (default: every row drawn)
 * @param {boolean} [o.oneTable] the rows in the header's own table (not the real layout)
 * @param {number[]} [o.checked]  rows whose checkbox is ticked
 * @param {number[]} [o.unlocked] rows whose checkbox is not locked (still available to tick)
 */
export function paymentPage({
  asOf, rows, headers = DEFAULT_HEADERS, boxes = true, totals = null, checked = [], unlocked = [], pages = 1,
  total = rows.length, oneTable = false,
}) {
  const body = rows.map((r, i) => statementRow(r, i, {
    boxes, checked: checked.includes(i), unlocked: unlocked.includes(i),
  })).join('');
  const headerRow = `<tr class="tr_header">
                <td>&nbsp;
                </td>${headers.map((h, i) => `
                <td align="center">
                    <span id="ctl00_cph_body_label${11 + i}">${esc(h)}</span>
                </td>`).join('')}
            </tr>`;
  const t = totals || {};
  const list = oneTable
    ? `<table border="1" cellpadding="0" cellspacing="0" class="tbl_dtl">${COLGROUP}<tbody>${headerRow}${body}</tbody></table>`
    : `<!-- Header table-->
        <table border="1" cellpadding="0" cellspacing="0" class="tbl_dtl">
            ${COLGROUP}
            <tbody>${headerRow}
        </tbody></table>
        <!-- Header table-->

        <!-- Repeater-->
        <div id="ctl00_cph_body_div_rpt_dtl" style="margin-top:-5px;margin-bottom:5px;overflow:scroll;overflow-x:hidden;width:960px;height:300px;">
            <span id="ctl00_cph_body_upd_rpt">
                            <table width="920px" border="1" cellpadding="0" cellspacing="0" class="tbl_dtl_rpt_paym" style="margin-top: -4px;">
                                ${COLGROUP}
                            <tbody>${body}
                            </tbody></table>
                    <!-- Repeater-->
                </span>
        </div>`;
  return frame('AR Shared Services', `
    <span id="ctl00_cph_body_upd_header">
            <fieldset class="fld_set_dtl">
                <table>
                    <tbody><tr><td>Mode of Payment</td><td><select name="ctl00$cph_body$ddlMode"><option>Check</option></select></td>
                        <td>Date of Payment</td><td><input name="ctl00$cph_body$txt_DateofPayment" type="text" readonly="readonly" class="controls"></td></tr>
                    <tr><td>Bank</td><td><input name="ctl00$cph_body$txtBank" type="text" class="controls"></td>
                        <td>Amount</td><td><input name="ctl00$cph_body$txtAmount" type="text" value=".00" class="controls"></td></tr>
                    <tr>
                        <td colspan="6" style="border: 1px solid #CCCCCC; background-color: #FEFBDA" align="center" class="td_message">Statement of Account as of
                            <span id="ctl00_cph_body_lbl_CutDate">${esc(asOf)}</span>
                        </td>
                    </tr>
                </tbody></table>
            </fieldset>
        </span>
    <!-- Detail-->
    <fieldset class="fld_set_dtl">
        <div id="ctl00_cph_body_UpdatePanel1">
                <table cellpadding="0" cellspacing="0" width="100%" style="margin-top: 5px;">
                    <tbody><tr>
                        <td align="right">
                            <span id="ctl00_cph_body_Label35" style="font-weight:bold;">Page: </span>
                            <span id="ctl00_cph_body_lbl_pge_no" style="font-weight:bold;">1</span>
                            &nbsp;&nbsp;&nbsp;
                        </td>
                    </tr>
                </tbody></table>
        </div>
        ${list}
        <div id="ctl00_cph_body_upd_tot">
                <!--Total-->
                <table border="1" cellpadding="0" cellspacing="0" class="tbl_dtl" style="margin-top: -7px">
                    <colgroup><col width="45%"><col width="9%"><col width="12%"><col width="12%"><col width="12%"><col width="10%"></colgroup>
                    <tbody><tr class="tr_total">
                        <td align="right"><span id="ctl00_cph_body_label28">Total:</span>&nbsp;</td>
                        <td align="right"><span id="ctl00_cph_body_lbl_TotInvAmt">${esc(t.invoice_amount ?? '')}</span>&nbsp;</td>
                        <td align="center">&nbsp;
                    <input name="ctl00$cph_body$txt_TotAmtPd" type="text" id="ctl00_cph_body_txt_TotAmtPd" disabled="disabled" style="width:100px;display: none;">
                            <input name="ctl00$cph_body$txt_TotAmtPd_disp" type="text" value="${esc(t.amount_paid ?? '')}" readonly="readonly" id="ctl00_cph_body_txt_TotAmtPd_disp" style="width:100px;">
                        </td>
                        <td align="right"><span id="ctl00_cph_body_lbl_TotAmtAdj">${esc(t.offsetting_amount ?? '')}</span>&nbsp;</td>
                        <td align="right"><input name="ctl00$cph_body$txt_TotOpAmt" type="text" value="${esc(t.open_amount ?? '')}" id="ctl00_cph_body_txt_TotOpAmt" style="width:100px;border: none;"></td>
                        <td align="right"><span id="ctl00_cph_body_lbl_TotPd">${esc(t.payment_amount ?? '0.00')}</span>&nbsp;</td>
                    </tr>
                </tbody></table>
                <!--Total-->
                ${pagerBlock({ pages, total, cols: 2 })}
                <table cellpadding="0" cellspacing="0" class="tbl_dtl"><tbody><tr class="td_message"><td></td><td>Remarks</td></tr>
                    <tr><td colspan="2"><textarea name="ctl00$cph_body$txt_Remarks" rows="2" cols="20" id="ctl00_cph_body_txt_Remarks" class="controls"></textarea></td></tr>
                </tbody></table>
                <table cellpadding="0" cellspacing="0" class="tbl_total" width="100%"><tbody><tr align="center">
                    <td align="left"><input id="Button1" type="button" value="Back" class="back_button" onclick="history.go(-1); return true;"></td>
                    <td align="right"><input type="submit" name="ctl00$cph_body$btn_print" value="Print" id="ctl00_cph_body_btn_print" class="back_button">
                        <input type="submit" name="ctl00$cph_body$btn_Process" value="Process" id="ctl00_cph_body_btn_Process" class="proc_button"></td>
                </tr></tbody></table>
        </div>
    </fieldset>
    <!-- Detail-->`);
}

// ── The Offsetting Summary ─────────────────────────────────────────────────────
//
// The same split as the statement: a header-only table (sortable headers are links,
// ARA Remarks a span), then the records in their own table. Status Date reads like
// "Nov 26 2026 10:15AM"; ARA Remarks is a read-only text area; under the list, Cancel,
// "Page [box] of N" with Go, << and >>, and "Total Records: N", followed by a hidden
// link whose text is a number.

/**
 * @param {object[]} records  { status_date, date_adjusted, adjustment_no, status, clearing_document_no, ara_remarks }
 * @param {number} total      "Total Records: N"
 * @param {number} [pages]    "Page 1 of N"; more than 1 makes >> pressable
 */
export function offsettingPage({ records, total = records.length, pages = 1 }) {
  const cols = `<colgroup>
                                <col width="40px"><col width="150px"><col width="150px"><col width="150px">
                                <col width="150px"><col width="150px"><col width="180px">
                            </colgroup>`;
  const rows = records.map((r, i) => {
    const n = `ctl00$cph_body$rpt_dtl$ctl${String(i + 1).padStart(2, '0')}`;
    const id = n.replace(/\$/g, '_');
    return `<tr id="${id}_tr" bgcolor="#CCFFCC">
		<td align="center">
                                <input id="${id}_cbx_check" type="checkbox" name="${n}$cbx_check">
                                <input type="hidden" name="${n}$hf_id" id="${id}_hf_id" value="${200 + i}">
                            </td>
		<td align="center">
                                <span id="${id}_lbl_dateadj" class="label_break">${esc(r.status_date)}</span>
                                <input type="hidden" name="${n}$hf_stat_code" id="${id}_hf_stat_code" value="S">
                            </td>
		<td align="center">
                                <span id="${id}_Label15" class="label_break">${esc(r.date_adjusted || '')}</span>
                            </td>
		<td align="center">
                                <a id="${id}_lbt_adjno" class="label_break" href="javascript:__doPostBack('${n}$lbt_adjno','')">${esc(r.adjustment_no)}</a>
                            </td>
		<td align="center">
                                <span id="${id}_lbl_status" class="label_break">${esc(r.status)}</span>
                            </td>
		<td align="center">
                                <span id="${id}_lbl_clearingdoc" class="label_break">${esc(r.clearing_document_no || '')}</span>
                            </td>
		<td align="center">
                                <textarea name="${n}$txt_araremarks" rows="2" cols="20" readonly="readonly" id="${id}_txt_araremarks" class="controls" style="width:170px;">${esc(r.ara_remarks || '')}</textarea>
                            </td>
	</tr>`;
  }).join('\n');
  const more = pages > 1;
  return frame('AR Shared Services', `
    <fieldset class="fld_set_hdr">
        <table><tbody><tr>
            <td><span id="ctl00_cph_body_Label1" style="font-weight:bold;">Status Date </span></td>
            <td>From <input name="ctl00$cph_body$txtFrom" type="text" value="11/01/2026" class="controls"></td>
            <td>To <input name="ctl00$cph_body$txtTo" type="text" value="11/30/2026" class="controls"></td>
            <td><span id="ctl00_cph_body_Label12" style="font-weight:bold;">Adjustment No.: </span><input name="ctl00$cph_body$txtAdjNo" type="text" class="controls"></td>
            <td><input type="submit" name="ctl00$cph_body$btnSearch" value="Search" class="back_button"></td>
        </tr></tbody></table>
    </fieldset>
    <fieldset class="fld_set_dtl">
        <div id="ctl00_cph_body_Updatepanel2">
                <table cellpadding="0" cellspacing="0" width="100%" style="margin-top: 5px;">
                    <tbody><tr>
                        <td align="right">
                            <span id="ctl00_cph_body_Label35" style="font-weight:bold;">Page: </span>
                            <span id="ctl00_cph_body_lbl_pge_no" style="font-weight:bold;">1</span>
                            &nbsp;&nbsp;&nbsp;
                        </td>
                    </tr>
                </tbody></table>
                <!-- Header table-->
                <input type="hidden" name="ctl00$cph_body$hf_sort_column" id="ctl00_cph_body_hf_sort_column" value="">
                <input type="hidden" name="ctl00$cph_body$hf_sort_order" id="ctl00_cph_body_hf_sort_order" value="">
                <table border="1" cellpadding="0" cellspacing="0" class="tbl_dtl">
                    ${cols}
                    <tbody><tr class="tr_header">
                        <td></td>
                        <td align="center">
                            <a id="ctl00_cph_body_lbtord_adjdate" href="javascript:__doPostBack('ctl00$cph_body$lbtord_adjdate','')" style="color:White;">Status Date</a>
                        </td>
                        <td align="center">
                            <a id="ctl00_cph_body_lbt_ord_dateadj" href="javascript:__doPostBack('ctl00$cph_body$lbt_ord_dateadj','')" style="color:White;">Date Adjusted</a>
                        </td>
                        <td align="center">
                            <a id="ctl00_cph_body_lbtord_ajdno" href="javascript:__doPostBack('ctl00$cph_body$lbtord_ajdno','')" style="color:White;">Adjustment No</a>
                        </td>
                        <td align="center">
                            <a id="ctl00_cph_body_lbtord_stat" href="javascript:__doPostBack('ctl00$cph_body$lbtord_stat','')" style="color:White;">Status</a>
                        </td>
                        <td align="center">
                            <a id="ctl00_cph_body_lbtord_cleardoc" href="javascript:__doPostBack('ctl00$cph_body$lbtord_cleardoc','')" style="color:White;">Clearing Document No.</a>
                        </td>
                        <td align="center">
                            <span id="ctl00_cph_body_Label3" class="label_break">ARA Remarks</span>
                        </td>
                    </tr>
                </tbody></table>
                <!-- Header table-->
        </div>
        <span id="ctl00_cph_body_upd_rpt">
                <!-- Repeater-->
                        <table border="1" cellpadding="0" cellspacing="0" class="tbl_dtl" style="margin-top: -8px">
                            ${cols}
                        <tbody>${rows}
                        </tbody></table>
                <!-- Repeater-->
                <!-- Process btn-->
                <table cellpadding="0" cellspacing="0" class="tbl_total">
                    <tbody><tr align="center">
                        <td align="left" class="style1" style="width: 230px">
                            <input type="submit" name="ctl00$cph_body$btnDelete" value="Cancel Offsetting" onclick="return confirm('Are you sure you want to CANCEL transaction?');" id="ctl00_cph_body_btnDelete" class="cancel_button">
                        </td>
                        <td align="center" class="style1" style="width: 500px">
                            <span id="ctl00_cph_body_Label8">Page </span>
                            <input name="ctl00$cph_body$txt_page_no" type="text" value="1" maxlength="8" id="ctl00_cph_body_txt_page_no" class="controls" style="height:15px;width:25px;">
                            <span id="ctl00_cph_body_Label9">of </span>
                            <span id="ctl00_cph_body_lbl_tot_page">${pages}</span>
                            &nbsp;
                            <input type="submit" name="ctl00$cph_body$btn_go_page" value="Go" id="ctl00_cph_body_btn_go_page"${more ? '' : ' disabled="disabled"'}>
                            <input type="submit" name="ctl00$cph_body$btn_prev" value="&lt;&lt;" id="ctl00_cph_body_btn_prev" disabled="disabled" class="next_button">
                            &nbsp;&nbsp;
                            <input type="submit" name="ctl00$cph_body$btn_next" value="&gt;&gt;" id="ctl00_cph_body_btn_next"${more ? '' : ' disabled="disabled"'} class="next_button">
                        </td>
                        <td class="style1" align="right">
                            <input type="submit" name="ctl00$cph_body$btnPrint" value="Print Adjustment Slip" class="back_button">
                        </td>
                    </tr>
                    <tr>
                        <td colspan="2" align="center">
                            <span id="ctl00_cph_body_Label4" class="td_texts">Total Records: </span>
                            <span id="ctl00_cph_body_lbl_tot">${total}</span>
                        </td>
                    </tr>
                </tbody></table>
                <!-- Process btn-->
                <a id="ctl00_cph_body_lbt_hid" href="javascript:__doPostBack('ctl00$cph_body$lbt_hid','')" style="display: none;">1</a>
            </span>
    </fieldset>`);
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
  // A delivery with a separate credit line: the group row (its net, the first member's
  // Document No., no checkbox), then the two members, hidden until expanded.
  { kind: 'net', doc_date: '11/10/26', document_no: '5190000103', reference_no: '9190000103', assignment_no: '0819000103',
    due_date: '12/10/26', invoice_amount: '20,480.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '20,480.00' },
  { expand: true, doc_date: '11/10/26', document_no: '5190000103', reference_no: '9190000103', assignment_no: '0819000103',
    due_date: '12/10/26', invoice_amount: '22,400.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '22,400.00' },
  { expand: true, doc_date: '11/10/26', document_no: '6190000103', reference_no: '', assignment_no: '0819000103',
    due_date: '11/10/26', invoice_amount: '-1,920.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '-1,920.00' },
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
  { status_date: 'Nov 26 2026 10:15AM', date_adjusted: 'Nov 27 2026  9:02AM', adjustment_no: 'ADJ2600011', status: 'Approved',
    clearing_document_no: '1590000011', ara_remarks: '590000099' },
  { status_date: 'Nov 29 2026  2:40PM', date_adjusted: '', adjustment_no: 'ADJ2600012', status: 'Submitted',
    clearing_document_no: '', ara_remarks: '' },
  { status_date: 'Nov 30 2026 11:05AM', date_adjusted: '', adjustment_no: 'ADJ2600013', status: 'Cancelled',
    clearing_document_no: '', ara_remarks: '' },
];

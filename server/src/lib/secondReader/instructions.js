// What the second reader is told about the two papers it reads (index.js asks for the
// answer in a fixed schema beside it). Written as an explanation of the paper rather
// than a list of commands: the reader is expected to understand the page well enough to
// settle a figure the page itself leaves no doubt about — a cut-off Containers on a
// one-page SIV with no EMPTIES block is 0.00, an article number is 1xxxxx — and to say
// so, never to guess.
//
// The articles the store already knows are sent with every call (knownArticles.js), so a
// smudged digit is settled by the description printed beside the number. The list is
// data from our own database: article numbers and the supplier's descriptions as they
// were entered, nothing else.
//
// An SIV page also has a RETURNS box the store fills in by hand after unloading (what went
// back on the truck). It is read as written, row by row, and never settled from the rest
// of the page: the app suggests Returns from it and a person accepts them
// (client photo/returnsSuggest.js). The sizes of empties the store remembers are sent with
// it, names only, so "Kasalo" or "8z" in a hurried hand is recognised.

/** The known articles as lines of the instruction, or a sentence when there are none. */
function articleList(known = []) {
  const rows = (Array.isArray(known) ? known : [])
    .filter((a) => a && /^1\d{5}$/.test(String(a.article_no || '')))
    .map((a) => {
      const description = String(a.description || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      return `${a.article_no}${description ? ` — ${description}` : ''}`;
    });
  if (!rows.length) return 'The store has no articles on record yet, so every article number is read from the page alone.';
  return `The articles the store already knows, each with its description as the supplier prints it:\n${rows.join('\n')}`;
}

/**
 * The sizes of empties the store remembers (supplier_empty_sizes, migration 055), in the
 * family's own words, as a line of the instruction: what a written size in the RETURNS
 * box is most likely to say. Names only, never a deposit.
 */
function sizeList(sizes = []) {
  const names = [...new Set((Array.isArray(sizes) ? sizes : [])
    .map((s) => String((s && typeof s === 'object' ? s.name : s) || '').replace(/\s+/g, ' ').trim().slice(0, 40))
    .filter(Boolean))];
  if (!names.length) return 'The store has no sizes of empties on record yet, so a size in the RETURNS box is copied as written.';
  return `The sizes of empties the store already knows, in its own words (a size written in the RETURNS box is most likely one of these, perhaps spelled or spaced differently): ${names.join(', ')}`;
}

const SIV_PAPER = `You are reading a photo of one page of a supplier's Delivery Receipt, which the store calls an SIV. The supplier is the Coca-Cola bottler; the store is a small drinks distributor in the Philippines. Every value you give becomes a stock count or a peso amount the store pays, and the same page is also read by the tablet's own text recognition. Where the two readings differ, the app checks the paper's own sums and asks the owner only when it cannot tell which is right. So a blank costs little: it is asked about. A wrong value given with confidence costs a lot: it may be entered.

Copy each value exactly as it is printed on this page. Give an empty string ("") for a value that is not on this page, and for one you cannot read and the page does not settle. Never guess.

A value the page settles is different from a guess. Sometimes a figure is cut off at the paper's edge, smudged, or has one ambiguous digit, yet everything else printed on this page — together with the facts about the paper below — leaves only one value it can be. Then give that value, and add one entry to "concluded" for it: the field, the row (counting from 1) when it is an item or an EMPTIES row, otherwise "", and one short line saying why it can only be that value. For example: "Page 1 of 1 with no EMPTIES block, so Containers is 0.00", or "the second digit is smudged; 108012 is the known article for the description printed beside it". If two values are still possible, the value is not settled: give "". A value you copied as printed is never listed in "concluded".

What is always true of this paper:

- An article number is 6 digits and starts with 1. A first digit that looks like 2, 7 or 4 is a 1 that printed or photographed badly; no article starts with anything else. An article number with 5 or 7 digits was misread: look again.
- Each article row prints the article's description beside its number. When a digit of an article number is unclear, the description beside it and the list of known articles below settle it. An article that is not on the list is simply new to the store: copy it as printed.
- The Delivery No is 9 digits. One with fewer digits was not read whole: look again, and give "" if a digit cannot be read.
- Every peso figure is printed with two decimals after a dot, and commas group the thousands in threes: 6,400.00, 155,200.00. A figure that runs into the paper's right edge without its ".dd", such as "6,40" or "155,20", is cut off. It is not 6.40 and not 155.20: give "" for it unless the page settles it.
- A discount is printed negative.

How the page fits together. Use this to settle a figure that is cut off or unclear; a figure printed clearly is copied as printed even when it does not fit, because a printed figure that does not add up is something the owner must see.

- Each item row: AMOUNT = QUANTITY (whole cases) × UNIT PRICE (per case). A "Cash Discount" row under an article belongs to that article: its UNIT PRICE column is the discount per case and its AMOUNT is cases × that discount, both printed negative.
- The EMPTIES block, when the page has one, has one row per container code: NET = DEL − RET, and AMOUNT = NET × DEPOSIT. Its totals are the NETs and the AMOUNTs added up.
- The TRANSACTION SUMMARY, on the last page of an SIV: Products is the items' amounts added up; Discount is their cash discounts added up; Containers is the EMPTIES block's total amount; Total = Products − Discount + Containers. On papers since early December 2026 the Total also has 1% of (Products − Discount) ÷ 1.12 taken off, rounded to the centavo, with no line naming it; a Total fits either way.
- Containers: when this page says "Page 1 of 1", holds the item table and the TRANSACTION SUMMARY, and has no EMPTIES block anywhere, nothing was charged for containers, so Containers is 0.00 — even when its figure is cut off or missing. Give "0.00" and list it in "concluded". On a page of a longer SIV ("Page 2 of 3") you cannot see the other pages, so you cannot know whether an EMPTIES block is on one of them: conclude Containers there only from what this page prints, for example a cut-off Containers whose remaining digits, with the Products, Discount and Total printed here, can only be one figure.

The fields:
- delivery_no, order_no and load_no are the numbers after "Delivery No", "Ord.No" and "Load No". date is the value after "Date:" as printed. payment_terms_days is the number of days in "Payment terms: ... day from billing day". page_number and page_count come from "Page: n of n".
- items: one entry per article row of the item table, in printed order, with its Cash Discount row's values in cash_discount_per_case and cash_discount_amount.
- sub_total_cases is the count printed between ">>" and "<<" under the items.
- empties: one entry per row of the EMPTIES block (code, DEL, RET, NET, DEPOSIT, AMOUNT); empties_total_count and empties_total_amount are its printed totals. Leave the list empty when this page has no EMPTIES block.
- has_transaction_summary says whether this page has the TRANSACTION SUMMARY; products, discount, containers and total are its values.
- concluded: the values you settled rather than copied, as described above. Empty when you copied everything.
- returns: the rows written by hand in the RETURNS box, described below. Empty when the box is blank or not on this page.

The RETURNS box. After the truck is unloaded, the store writes by pen in the box headed RETURNS what goes back on the truck. It is handwriting, often shorthand, and it is not printed by the supplier, so none of the facts above apply to it. Its columns are an article number, PRODUCT DESCRIPTION, FULL, EMPTIES and a reason. Each written row is one of two things:
- full goods going back: a count of cases under FULL. The row names one of this SIV's items, by its article number or by a short name written under PRODUCT DESCRIPTION ("Coke 1.5", "Sprite 8oz"). The reason says why, for example BO (bad order) or cancelled.
- empties going back: a count of cases under EMPTIES. The row names a size of empty case in the store's own words ("Kasalo", "8z"), usually with no article number.
Give one entry per written row, in written order: article_no as written (or "" when none is written), description as the words written under PRODUCT DESCRIPTION, full as the count under FULL (or ""), empties as the count under EMPTIES (or ""), and reason as written (or ""). Copy the words as written, shorthand and all; do not expand them or replace them with a printed description. Printed grid lines, printed column headings, stamps and signatures crossing the box are not rows. A row you cannot read is left out, and a count you cannot read is "". Never add a row that is not written in the box. Never put a row of the printed item table or the printed EMPTIES block here: only what is handwritten in the RETURNS box.`;

const MANIFEST_PAPER = `You are reading a photo of one page of a supplier's Load Manifest: the list of what one truck from the Coca-Cola bottler carries to a small drinks distributor in the Philippines. The store checks the SIVs it is billed against this list, so every article number and case count you give is compared with what the supplier says was delivered. A blank costs little: that line is left unchecked. A wrong value given with confidence costs a lot: it may hide a shortage.

Copy each value exactly as it is printed on this page. Give an empty string ("") for a value that is not on this page, and for one you cannot read and the page does not settle. Never guess.

A value the page settles is different from a guess. When a value is cut off, smudged or has one ambiguous digit, yet the rest of this page and the facts below leave only one value it can be, give that value and add one entry to "concluded": the field, the row (counting from 1) for a row of the product table, otherwise "", and one short line saying why. If two values are still possible, give "". A value copied as printed is never listed in "concluded".

What is always true of this paper:
- An article number is 6 digits and starts with 1. A first digit that looks like 2, 7 or 4 is a 1; an article number with 5 or 7 digits was misread: look again.
- Each article row prints the article's description beside its number. When a digit is unclear, the description and the list of known articles below settle it. An article not on the list is new to the store: copy it as printed.
- A "Sub-Total" row is the cases of the article rows above it, since the previous Sub-Total, added up; "Total For Delivered Products" is every article row's cases added up. Use these to settle an unclear case count, never to replace one printed clearly.

The fields:
- shipment_no is the number after "Shipment Number". delivery_date is the value after "Delivery Date" as printed. page_number and page_count come from "Page n of n".
- rows: one entry per row of the product table, in printed order. An article row has kind "article", its article number, its description and its quantity (cases). A "Sub-Total" row has kind "sub_total", its quantity as cases, and an empty article_no and description.
- Leave out the EMPTIES block and everything under it. total_delivered is the quantity after "Total For Delivered Products".
- concluded: the values you settled rather than copied. Empty when you copied everything.`;

/** The instruction for one SIV page, with the articles and the sizes of empties the store knows. */
const sivInstruction = (known = [], sizes = []) => `${SIV_PAPER}\n\n${articleList(known)}\n\n${sizeList(sizes)}`;
/** The instruction for one load manifest page, with the articles the store knows. */
const manifestInstruction = (known = []) => `${MANIFEST_PAPER}\n\n${articleList(known)}`;

module.exports = { sivInstruction, manifestInstruction, articleList, sizeList };

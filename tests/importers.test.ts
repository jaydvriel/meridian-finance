import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../server/src/db/connection.js';
import { ensureSeeded } from '../server/src/db/seedDemo.js';
import {
  confirmImport,
  parseGenericCsv,
  parseNbdbCsv,
  parseNbcCsv,
  parseNbcOfx,
  previewImport,
} from '../server/src/services/importers/index.js';

describe('Importers (NBC CSV/OFX, NBDB 15-col CSV, Generic CSV)', () => {
  let db: DatabaseSync;
  let liveChequingId: string;
  let liveNbdbCadId: string;

  beforeEach(() => {
    db = openDatabase(':memory:');
    ensureSeeded(db);

    const now = '2026-12-11T17:00:00.000Z';
    liveChequingId = 'live-acc-chequing';
    liveNbdbCadId = 'live-acc-nbdb-tfsa';

    db.prepare(`
      INSERT INTO accounts
        (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, is_hidden, source, created_at, updated_at)
      VALUES (?, 'live', NULL, NULL, 'National Bank of Canada', 'NBC Chequing', '1111', 'banking', 'chequing', 'CAD', 5000, 0, 'manual', ?, ?)
    `).run(liveChequingId, now, now);

    db.prepare(`
      INSERT INTO accounts
        (id, workspace, connection_id, external_account_id, institution, name, mask, account_class, subtype, currency, balance, is_hidden, source, created_at, updated_at)
      VALUES (?, 'live', NULL, NULL, 'National Bank Direct Brokerage', 'NBDB TFSA', '2222', 'investment', 'tfsa', 'CAD', 1000, 0, 'manual', ?, ?)
    `).run(liveNbdbCadId, now, now);
  });

  afterEach(() => {
    db.close();
  });

  it('parses French NBC semicolon CSV with French numbers, DD/MM/YYYY dates, and auto-categorizes via workspace rules', () => {
    const frCsv = [
      'Date;Description;Retrait;Dépôt;Solde',
      '05/12/2026;IGA EXTRA RACHEL;;;"2 345,67"',
      '05/12/2026;IGA EXTRA RACHEL;"128,45";;"2 217,22"',
      '04/12/2026;PAIE EMPLOYEUR TECH MONTREAL;;"2 258,16";"2 345,67"',
      '03/12/2026;HYDRO-QUEBEC FACTURE;"1 234,56";;"87,51"',
    ].join('\n');

    const parsed = parseNbcCsv(frCsv);
    expect(parsed.sourceType).toBe('nbc_csv');
    expect(parsed.rows).toHaveLength(3);

    expect(parsed.rows[0]).toMatchObject({
      date: '2026-12-05',
      description: 'IGA EXTRA RACHEL',
      amount: -128.45,
      currency: 'CAD',
    });
    expect(parsed.rows[1]).toMatchObject({
      date: '2026-12-04',
      amount: 2258.16,
    });
    expect(parsed.rows[2]).toMatchObject({
      date: '2026-12-03',
      amount: -1234.56,
    });

    const preview = previewImport(db, 'live', {
      content: frCsv,
      fileName: 'nbc_chequing_fr.csv',
      accountId: liveChequingId,
    });
    expect(preview.sourceType).toBe('nbc_csv');
    expect(preview.totalRows).toBe(3);
    expect(preview.rows[0].category).toBe('Groceries');
    expect(preview.rows[0].bucket).toBe('needs');
    expect(preview.rows[0].merchant).toBe('IGA');
    expect(preview.rows[1].category).toBe('Payroll');
    expect(preview.rows[1].bucket).toBe('income');
    expect(preview.rows[2].category).toBe('Utilities');
    expect(preview.rows[2].merchant).toBe('Hydro-Québec');
  });

  it('parses English NBC comma/tab CSV with MM/DD/YYYY and YYYY-MM-DD dates and detects duplicates on re-import', () => {
    const enCsv = [
      'Date,Description,Debit,Credit,Balance',
      '12/15/2026,TIM HORTONS #1428 MONTREAL,8.45,,1500.00',
      '12/16/2026,VIREMENT NBDB TFSA,450.00,,1050.00',
      '2026-12-17,COSTCO WHOLESALE #542,195.20,,854.80',
    ].join('\n');

    const parsed = parseNbcCsv(enCsv);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0].date).toBe('2026-12-15');
    expect(parsed.rows[0].amount).toBe(-8.45);
    expect(parsed.rows[1].date).toBe('2026-12-16');
    expect(parsed.rows[1].amount).toBe(-450);
    expect(parsed.rows[2].date).toBe('2026-12-17');
    expect(parsed.rows[2].amount).toBe(-195.2);

    const preview1 = previewImport(db, 'live', {
      content: enCsv,
      accountId: liveChequingId,
    });
    expect(preview1.duplicateCount).toBe(0);
    expect(preview1.rows[1].isTransfer).toBe(true);
    expect(preview1.rows[1].bucket).toBe('transfer');

    const confirmed = confirmImport(db, 'live', {
      accountId: liveChequingId,
      sourceType: preview1.sourceType,
      rows: preview1.rows,
    });
    expect(confirmed.importedTransactions).toBe(3);
    expect(confirmed.skippedDuplicates).toBe(0);

    // Re-preview same CSV -> all 3 rows flagged as duplicates
    const preview2 = previewImport(db, 'live', {
      content: enCsv,
      accountId: liveChequingId,
    });
    expect(preview2.duplicateCount).toBe(3);
    expect(preview2.rows.every((r) => r.isDuplicate && !r.selected)).toBe(true);

    // Tab-delimited support
    const tabCsv = 'Date\tDescription\tAmount\n2026-12-18\tSAQ SELECTION\t-42.10\n';
    const tabParsed = parseNbcCsv(tabCsv);
    expect(tabParsed.rows).toHaveLength(1);
    expect(tabParsed.rows[0].amount).toBe(-42.1);
  });

  it('parses NBC OFX/QFX SGML & XML blocks and deduplicates deterministically by FITID', () => {
    const ofxSgml = `
OFXHEADER:100
DATA:OFXSGML
VERSION:102
<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<CURDEF>CAD
<BANKACCTFROM>
<BANKID>0006
<ACCTID>4821001
<ACCTTYPE>CHECKING
</BANKACCTFROM>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261201120000[-5:EST]
<TRNAMT>-108.40
<FITID>NBC20261201001
<NAME>IGA EXTRA MARCHE
<MEMO>Interac purchase
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT</TRNTYPE>
<DTPOSTED>20261205</DTPOSTED>
<TRNAMT>2258.16</TRNAMT>
<FITID>NBC20261205002</FITID>
<NAME>PAIE EMPLOYEUR TECH</NAME>
<MEMO>Depot direct</MEMO>
</STMTTRN>
</BANKTRANLIST>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

    const parsed = parseNbcOfx(ofxSgml);
    expect(parsed.sourceType).toBe('nbc_ofx');
    expect(parsed.currency).toBe('CAD');
    expect(parsed.accountInfo?.bankId).toBe('0006');
    expect(parsed.accountInfo?.accountId).toBe('4821001');
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      date: '2026-12-01',
      amount: -108.4,
      description: 'IGA EXTRA MARCHE - Interac purchase',
      externalId: 'ofx:NBC20261201001',
    });
    expect(parsed.rows[1]).toMatchObject({
      date: '2026-12-05',
      amount: 2258.16,
      externalId: 'ofx:NBC20261205002',
    });

    const p1 = previewImport(db, 'live', { content: ofxSgml, accountId: liveChequingId });
    expect(p1.sourceType).toBe('nbc_ofx');
    expect(p1.rows[0].category).toBe('Groceries');
    expect(p1.rows[1].category).toBe('Payroll');

    const c1 = confirmImport(db, 'live', {
      accountId: liveChequingId,
      sourceType: 'nbc_ofx',
      rows: p1.rows,
    });
    expect(c1.importedTransactions).toBe(2);

    const p2 = previewImport(db, 'live', { content: ofxSgml, accountId: liveChequingId });
    expect(p2.duplicateCount).toBe(2);
  });

  it('parses English 15-col pipe-delimited NBDB CSV, normalizes TSX .TO, detects USD sub-accounts, and updates holdings quantity & avg_cost', () => {
    const nbdbEnPipe = [
      'Account number|Account description|Trade date|Settlement date|Processing date|Market|Symbol|Description|Operation|Quantity|Price|Commission|Net amount|Balance as at settlement date|Current balance',
      '6101-A|TFSA CAD|2026-11-01|2026-11-03|2026-11-03|||Contribution to TFSA|Deposit||||1000.00|1000.00|1000.00',
      '6101-A|TFSA CAD|2026-11-02|2026-11-04|2026-11-04|TSX|XEQT|iShares Core Equity ETF|Buy|10|30.00|0.00|-300.00|700.00|700.00',
      '6101-A|TFSA CAD|2026-11-15|2026-11-17|2026-11-17|CDN|XEQT|iShares Core Equity ETF|Buy|10|34.00|0.00|-340.00|360.00|360.00',
      '6101-A|TFSA CAD|2026-12-01|2026-12-03|2026-12-03|TSX|XEQT|iShares Core Equity ETF|Sell|5|36.00|0.00|180.00|540.00|540.00',
      '6101-A|TFSA CAD|2026-12-05|2026-12-05|2026-12-05|TSX|NA|National Bank Dividend|Dividend||||25.50|565.50|565.50',
      '6103-B|RRSP USD|2026-12-06|2026-12-08|2026-12-08|NASDAQ|MSFT|Microsoft Corp|Buy|2|400.00|0.00|-800.00|200.00|200.00',
    ].join('\n');

    const parsed = parseNbdbCsv(nbdbEnPipe);
    expect(parsed.delimiter).toBe('|');
    expect(parsed.language).toBe('en');
    expect(parsed.rows).toHaveLength(6);

    expect(parsed.rows[0]).toMatchObject({ activityType: 'deposit', symbol: null, amount: 1000, currency: 'CAD' });
    expect(parsed.rows[1]).toMatchObject({ activityType: 'buy', symbol: 'XEQT.TO', quantity: 10, price: 30, amount: -300, currency: 'CAD' });
    expect(parsed.rows[2]).toMatchObject({ activityType: 'buy', symbol: 'XEQT.TO', quantity: 10, price: 34, amount: -340, currency: 'CAD' });
    expect(parsed.rows[3]).toMatchObject({ activityType: 'sell', symbol: 'XEQT.TO', quantity: 5, price: 36, amount: 180, currency: 'CAD' });
    expect(parsed.rows[4]).toMatchObject({ activityType: 'dividend', symbol: 'NA.TO', amount: 25.5, currency: 'CAD' });
    expect(parsed.rows[5]).toMatchObject({ activityType: 'buy', symbol: 'MSFT', quantity: 2, price: 400, amount: -800, currency: 'USD' });

    const preview = previewImport(db, 'live', {
      content: nbdbEnPipe,
      accountId: liveNbdbCadId,
    });
    expect(preview.sourceType).toBe('nbdb_csv');
    expect(preview.totalRows).toBe(6);

    const confirmed = confirmImport(db, 'live', {
      accountId: liveNbdbCadId,
      sourceType: 'nbdb_csv',
      rows: preview.rows,
    });
    expect(confirmed.importedActivities).toBe(6);

    // XEQT.TO: Buy 10 @ 30 + Buy 10 @ 34 -> 20 @ 32.00; Sell 5 -> 15 @ 32.00
    const xeqtHolding = db
      .prepare(`SELECT quantity, avg_cost, currency FROM holdings WHERE workspace = 'live' AND account_id = ? AND symbol = 'XEQT.TO'`)
      .get(liveNbdbCadId) as { quantity: number; avg_cost: number; currency: string };
    expect(xeqtHolding.quantity).toBe(15);
    expect(xeqtHolding.avg_cost).toBe(32);
    expect(xeqtHolding.currency).toBe('CAD');

    const msftHolding = db
      .prepare(`SELECT quantity, avg_cost, currency FROM holdings WHERE workspace = 'live' AND account_id = ? AND symbol = 'MSFT'`)
      .get(liveNbdbCadId) as { quantity: number; avg_cost: number; currency: string };
    expect(msftHolding.quantity).toBe(2);
    expect(msftHolding.avg_cost).toBe(400);
    expect(msftHolding.currency).toBe('USD');

    // Re-preview detects all 6 NBDB activities as duplicates
    const preview2 = previewImport(db, 'live', {
      content: nbdbEnPipe,
      accountId: liveNbdbCadId,
    });
    expect(preview2.duplicateCount).toBe(6);
  });

  it('parses French 15-col comma/semicolon NBDB CSV with French operations, numbers, and USD account description', () => {
    const nbdbFrComma = [
      'Numéro de compte,Description du compte,Date de transaction,Date de règlement,Date de traitement,Marché,Symbole,Description,Opération,Quantité,Prix,Commission,Montant net,Solde à la date de règlement,Solde courant',
      '6104-F,CELI CAD,02/12/2026,04/12/2026,04/12/2026,TSXV,XEQT,iShares ETF,Achat,25,35.00,0.00,-875.00,125.00,125.00',
      '6104-F,CELI CAD,03/12/2026,05/12/2026,05/12/2026,NEO,VFV,Vanguard SP500,Vente,5,140.00,0.00,700.00,825.00,825.00',
      '6104-F,CELI CAD,04/12/2026,04/12/2026,04/12/2026,TSX,VDY,Vanguard Div,Dividende,,,,64.50,889.50,889.50',
      '6105-U,REER USD,05/12/2026,05/12/2026,05/12/2026,,,Cotisation REER USD,Dépôt,,,,1500.00,1500.00,1500.00',
      '6105-U,REER USD,06/12/2026,06/12/2026,06/12/2026,,,Transfert sortant,Retrait,,,,-200.00,1300.00,1300.00',
      '6105-U,REER USD,07/12/2026,07/12/2026,07/12/2026,,,Frais admin,Frais,,,,-9.95,1290.05,1290.05',
      '6105-U,REER USD,08/12/2026,08/12/2026,08/12/2026,,,Intérêt mensuel,Intérêt,,,,3.25,1293.30,1293.30',
    ].join('\n');

    const parsed = parseNbdbCsv(nbdbFrComma);
    expect(parsed.delimiter).toBe(',');
    expect(parsed.language).toBe('fr');
    expect(parsed.rows).toHaveLength(7);

    expect(parsed.rows[0]).toMatchObject({ date: '2026-12-02', activityType: 'buy', symbol: 'XEQT.TO', quantity: 25, price: 35, amount: -875, currency: 'CAD' });
    expect(parsed.rows[1]).toMatchObject({ date: '2026-12-03', activityType: 'sell', symbol: 'VFV.TO', quantity: 5, price: 140, amount: 700, currency: 'CAD' });
    expect(parsed.rows[2]).toMatchObject({ date: '2026-12-04', activityType: 'dividend', symbol: 'VDY.TO', amount: 64.5, currency: 'CAD' });
    expect(parsed.rows[3]).toMatchObject({ date: '2026-12-05', activityType: 'deposit', symbol: null, amount: 1500, currency: 'USD' });
    expect(parsed.rows[4]).toMatchObject({ date: '2026-12-06', activityType: 'withdrawal', symbol: null, amount: -200, currency: 'USD' });
    expect(parsed.rows[5]).toMatchObject({ date: '2026-12-07', activityType: 'fee', symbol: null, amount: -9.95, currency: 'USD' });
    expect(parsed.rows[6]).toMatchObject({ date: '2026-12-08', activityType: 'interest', symbol: null, amount: 3.25, currency: 'USD' });

    const preview = previewImport(db, 'live', {
      content: nbdbFrComma,
      accountId: liveNbdbCadId,
    });
    expect(preview.rows[5]).toMatchObject({ category: 'Investment Fee', bucket: 'wants', activityType: 'fee' });
    expect(preview.rows[6]).toMatchObject({ category: 'Interest', bucket: 'income', activityType: 'interest' });

    const confirm1 = confirmImport(db, 'live', {
      accountId: liveNbdbCadId,
      sourceType: 'nbdb_csv',
      rows: preview.rows,
    });
    expect(confirm1.importedActivities).toBe(7);

    // Confirming again skips all duplicates cleanly
    const previewDup = previewImport(db, 'live', {
      content: nbdbFrComma,
      accountId: liveNbdbCadId,
    });
    expect(previewDup.duplicateCount).toBe(7);
    const confirm2 = confirmImport(db, 'live', {
      accountId: liveNbdbCadId,
      sourceType: 'nbdb_csv',
      rows: previewDup.rows,
      skipDuplicates: true,
    });
    expect(confirm2.importedActivities).toBe(0);
    expect(confirm2.skippedDuplicates).toBe(7);
  });

  it('parses generic CSV with auto-detected columns and explicit column mapping', () => {
    const genericCsv = [
      'Posted Date,Merchant Name,Tx Value,Currency',
      '2026-12-10,Metro Plus Montreal,-74.30,CAD',
      '2026-12-11,Refund Store,15.00,CAD',
    ].join('\n');

    const autoParsed = parseGenericCsv(genericCsv);
    expect(autoParsed.rows).toHaveLength(2);
    expect(autoParsed.rows[0]).toMatchObject({
      date: '2026-12-10',
      merchant: 'Metro Plus Montreal',
      amount: -74.3,
      currency: 'CAD',
    });

    const mapped = parseGenericCsv(genericCsv, {
      dateColumn: 'Posted Date',
      descriptionColumn: 'Merchant Name',
      amountColumn: 'Tx Value',
      invertAmount: true,
    });
    expect(mapped.rows[0].amount).toBe(74.3);
    expect(mapped.rows[1].amount).toBe(-15);
  });
});

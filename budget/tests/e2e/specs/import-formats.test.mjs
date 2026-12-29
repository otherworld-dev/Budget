/** Statements in the banks' own formats: OFX, QIF, camt.053 and spreadsheets. */
import { readFileSync } from 'node:fs';
import { assert, browserTests, dates } from '../lib/app.mjs';
import { as, balance, ledger, wizard } from './import-help.mjs';

// The example number every IBAN guide prints
const IBAN = 'DE89370400440532013000';
const app = browserTests('import-formats', {
    seed: async (api) => {
        const account = (name, more = {}) => api.post('/api/accounts', { name, type: 'checking', currency: 'GBP', balance: 0, ...more });
        return {
            bank: await account('Bank', { accountNumber: '12345678' }), card: await account('Card', { type: 'credit_card' }),
            quicken: await account('Quicken'), amp: await account('Ampersand'), days: await account('Days'), savings: await account('Savings', { type: 'savings' }),
            konto: await account('Konto', { currency: 'EUR', iban: IBAN }),
            xlsx: await account('Sheet xlsx'), xls: await account('Sheet xls'), ods: await account('Sheet ods'), html: await account('Sheet html'), tab: await account('Sheet tab'),
        };
    },
});
const it = wizard(app);
const d = (n) => dates.day(-n);
const compact = (date) => date.replaceAll('-', '');
const target = (source) => app.$(`.destination-account-select[data-source-id="${source}"]`);
const all = (t) => `${t.description}|${t.vendor ?? ''}|${t.notes ?? ''}|${t.reference ?? ''}`;

const ofx = (...rows) => `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:USASCII
CHARSET:1252

<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>${compact(d(0))}<LANGUAGE>ENG</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS><CURDEF>GBP
<BANKACCTFROM><BANKID>400000<ACCTID>12345678<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>${compact(d(30))}<DTEND>${compact(d(0))}
${rows.map(([type, day, amount, id, name, memo]) => `<STMTTRN><TRNTYPE>${type}<DTPOSTED>${compact(day)}120000[0:GMT]<TRNAMT>${amount}<FITID>${id}<NAME>${name}${memo ? `<MEMO>${memo}` : ''}</STMTTRN>`).join('\n')}
</BANKTRANLIST><LEDGERBAL><BALAMT>431.45<DTASOF>${compact(d(0))}</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

app.feature('OFX: the account is known by its number, name and memo are kept', ['import.ofx', 'import.duplicates'], async ({ api, data, $, text, shot }) => {
    const first = [['DEBIT', d(12), '-68.55', 'A1', 'GROCER', 'CARD 1234'], ['CREDIT', d(10), '500.00', 'A2', 'EMPLOYER', ''], ['CHECK', d(9), '-20.00', 'A3', 'CHEQUE', '']];
    await it.choose('june.ofx', ofx(...first));
    assert.equal(await $('#map-amount').isVisible(), false, 'amount and date are the file\'s own');
    await it.next();
    assert.match(await text('.account-mapping-row'), /12345678 .*3 transactions.*Balance: £431\.45/);
    assert.equal(await target('12345678').inputValue(), String(data.bank.id));
    assert.deepEqual(await it.counts(), [3, 3, 0, 0]);
    await shot('ofx');
    assert.match(await it.run(), /imported 3/);
    const once = [`${d(12)} -68.55 GROCER|GROCER|CARD 1234|A1`, `${d(10)} 500.00 EMPLOYER|EMPLOYER||A2`, `${d(9)} -20.00 CHEQUE|CHEQUE||A3`];
    assert.deepEqual(await ledger(api, data.bank, all), once);
    assert.equal(await balance(api, data.bank), 411.45);

    // The next statement overlaps; the bank tidied a name but kept its number
    await it.choose('july.ofx', ofx([...first[0].with(4, 'GROCER STORES')], first[1], first[2], ['DEBIT', d(2), '-5.00', 'A4', 'KIOSK', '']));
    await it.next();
    assert.deepEqual(await it.counts(), [4, 1, 3, 0]);
    await it.run();
    assert.deepEqual(await ledger(api, data.bank, all), [...once, `${d(2)} -5.00 KIOSK|KIOSK||A4`]);
});

app.feature('OFX: the memo can be the description, and a skipped account stays out', ['import.ofx'], async ({ api, data, settle }) => {
    const file = ofx(['DEBIT', d(3), '-9.99', 'M1', 'POS 0042', 'Book shop']).replace('<ACCTID>12345678', '<ACCTID>99990000');
    const before = await ledger(api, data.bank);
    await it.choose('memo.ofx', file);
    await it.tick('description', ['memo']);
    await it.next();
    await target('99990000').selectOption(String(data.card.id));
    await settle();
    await it.run();
    assert.deepEqual(await ledger(api, data.card, all), [`${d(3)} -9.99 Book shop|POS 0042||M1`]);
    assert.deepEqual(await ledger(api, data.bank), before);
    // Next time that account is still sent there
    await it.choose('memo.ofx', file);
    await it.next();
    assert.equal(await target('99990000').inputValue(), String(data.card.id));
    assert.deepEqual(await it.counts(), [1, 0, 1, 0]);
    // With no account picked nothing is imported
    await target('99990000').selectOption('');
    await app.$('#import-btn').click();
    await app.toast(/map at least one account/);
    await app.click('#cancel-import-btn');
});

app.feature('OFX: "&amp;" in a name is an ampersand', ['import.ofx'], async ({ api, data, settle }) => {
    await it.choose('amp.ofx', ofx(['DEBIT', d(1), '-3.00', 'P1', 'FISH &amp; CHIPS', 'Salt &lt;extra&gt;']).replace('<ACCTID>12345678', '<ACCTID>77770000'));
    await it.next();
    await target('77770000').selectOption(String(data.amp.id));
    await settle();
    await it.run();
    assert.deepEqual(await ledger(api, data.amp, all), [`${d(1)} -3.00 FISH & CHIPS|FISH & CHIPS|Salt <extra>|P1`]);
});

app.feature('QIF: several accounts, categories left alone, check numbers', ['import.qif', 'import.duplicates'], async ({ api, data, settle, text }) => {
    const [early, late] = [dates.inMonth(-1, 14), dates.inMonth(-1, 27)];
    const file = `!Type:Cat
NFood
DGroceries
E
^
!Account
NMy cheque account
TBank
^
!Type:Bank
D${as('DD/MM/YYYY', late)}
T-1,250.75
N1042
PLandlord
MRent for the month
^
D${as('DD/MM/YYYY', early)}
T2,000.00
PEmployer
MSalary
^
!Account
NMy savings
TBank
^
!Type:Bank
D${as('DD/MM/YYYY', early)}
T10.00
PInterest
^
`;
    const load = async () => { await it.choose('money.qif', file); await it.next(); };
    await load();
    assert.match(await text('#account-mapping-list'), /My cheque account .*2 transactions/);
    await target('My cheque account').selectOption(String(data.quicken.id));
    await target('My savings').selectOption(String(data.savings.id));
    await settle();
    assert.deepEqual(await it.counts(), [3, 3, 0, 0]);
    assert.match(await it.run(), /imported 3/);
    const once = [`${early} 2000.00 Employer|Employer|Salary`, `${late} -1250.75 Landlord|Landlord|Rent for the month|1042`];
    // A row without a check number gets a made-up reference of its own
    const show = (t) => all(t).replace(/\|(qif_.*)?$/, '');
    assert.deepEqual(await ledger(api, data.quicken, show), once);
    assert.deepEqual(await ledger(api, data.savings), [`${early} 10.00 Interest`]);
    await load();
    assert.equal(await target('My savings').inputValue(), String(data.savings.id), 'the choice is remembered');
    assert.deepEqual(await it.counts(), [3, 0, 3, 0]);
    await it.run();
    assert.deepEqual(await ledger(api, data.quicken, show), once);
});

app.feature('QIF: day and month told by the rest of the file, as in a CSV', ['import.qif'], async ({ api, data, settle }) => {
    const [early, late] = [dates.inMonth(-1, 4), dates.inMonth(-1, 27)];
    await it.choose('uk.qif', `!Type:Bank\n${[early, late].map((day) => `D${as('DD/MM/YYYY', day)}\nT-1.00\nPDay\n^\n`).join('')}`);
    await it.next();
    await app.$('.destination-account-select').selectOption(String(data.days.id));
    await settle();
    await it.run();
    assert.deepEqual(await ledger(api, data.days), [`${early} -1.00 Day`, `${late} -1.00 Day`]);
});

const entry = (amount, way, day, ref, inside = '', text = '') => `<Ntry><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${way}</CdtDbtInd><Sts>BOOK</Sts>
<BookgDt><Dt>${day}</Dt></BookgDt><ValDt><Dt>${day}</Dt></ValDt><AcctSvcrRef>${ref}</AcctSvcrRef>${inside && `<NtryDtls>${inside}</NtryDtls>`}${text && `<AddtlNtryInf>${text}</AddtlNtryInf>`}</Ntry>`;
const part = (side, name, note, amount) => `<TxDtls>${amount ? `<Amt Ccy="EUR">${amount}</Amt>` : ''}<RltdPties><${side}><Nm>${name}</Nm></${side}></RltdPties>${note && `<RmtInf><Ustrd>${note}</Ustrd></RmtInf>`}</TxDtls>`;
const camt = (...entries) => `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>1</MsgId></GrpHdr><Stmt><Id>S1</Id>
<Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>
<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">2807.90</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${d(1)}</Dt></Dt></Bal>
${entries.join('\n')}</Stmt></BkToCstmrStmt></Document>`;

app.feature('camt.053: known by IBAN, a batch becomes its parts', ['import.camt', 'import.duplicates'], async ({ api, data, text }) => {
    const entries = [
        entry('3000.00', 'CRDT', d(9), 'R1', part('Dbtr', 'Acme GmbH', 'Gehalt'), 'Gutschrift'),
        entry('42.10', 'DBIT', d(8), 'R2', part('Cdtr', 'Supermarkt Nord', ''), 'Kartenzahlung'),
        entry('150.00', 'DBIT', d(7), 'R3', part('Cdtr', 'Vermieter', 'Miete', '100.00') + part('Cdtr', 'Stadtwerke', 'Strom', '50.00')),
    ];
    await it.choose('statement.xml', camt(...entries));
    await it.next();
    assert.equal(await target(IBAN).inputValue(), String(data.konto.id));
    assert.match(await text('.account-mapping-row'), /Balance: €2,807\.90/);
    assert.deepEqual(await it.counts(), [4, 4, 0, 0]);
    assert.match(await it.run(), /imported 4/);
    const once = [`${d(9)} 3000.00 Gehalt|Acme GmbH|Gutschrift`, `${d(8)} -42.10 Supermarkt Nord|Supermarkt Nord|Kartenzahlung`,
        `${d(7)} -100.00 Miete|Vermieter|`, `${d(7)} -50.00 Strom|Stadtwerke|`];
    const show = (t) => `${t.description}|${t.vendor ?? ''}|${t.notes ?? ''}`;
    assert.deepEqual(await ledger(api, data.konto, show), once);
    assert.equal(await balance(api, data.konto), 2807.9);

    await it.choose('statement-2.xml', camt(...entries, entry('7.00', 'DBIT', d(1), 'R4', '', 'Gebühr')));
    await it.next();
    assert.deepEqual(await it.counts(), [5, 1, 4, 0]);
    await it.run();
    assert.deepEqual(await ledger(api, data.konto, show), [...once, `${d(1)} -7.00 Gebühr|Gebühr|`]);
});

const sheet = (name) => readFileSync(new URL(`../../fixtures/spreadsheets/${name}`, import.meta.url));

for (const [name, account] of [['statement.xlsx', 'xlsx'], ['statement.xls', 'xls'], ['statement.ods', 'ods']]) {
    app.feature(`a spreadsheet as the bank made it: ${name}`, ['import.spreadsheet'], async ({ api, data, $ }) => {
        await it.choose(name, sheet(name));
        for (const [box, label] of [['date', 'Data'], ['amount', 'Importo']]) await $(`#map-${box}`).selectOption({ label });
        await it.tick('description', ['Descrizione']);
        await it.tick('notes', ['Note']);
        await it.next();
        await it.into(`Sheet ${account}`);
        assert.match(await it.run(), /imported 3/);
        assert.deepEqual(await ledger(api, data[account], (t) => `${t.description}|${t.notes ?? ''}`),
            ['2026-10-01 -1234.50 Pagamento POS, Bar Centrale|', '2026-10-10 2000.00 Bonifico stipendio|Ottobre', '2026-10-12 -3.40 Caffè, cornetto|Più "dolce"']);
    });
}

app.feature('a web page or text saved as .xls', ['import.spreadsheet'], async ({ api, data, $, text }) => {
    const load = async (name, account) => {
        await it.choose(name, sheet(name));
        for (const [box, label] of [['date', 'Data'], ['amount', 'Importo']]) await $(`#map-${box}`).selectOption({ label });
        await it.tick('description', ['Descrizione']);
        await it.next();
        await it.into(account);
    };
    // 03/10 alone can be read either way: the month first, as the guide says
    await load('html-cp1252.xls', 'Sheet html');
    assert.match(await text('#import-skipped-rows'), /1 of 2 rows/, 'the totals line has no date');
    await it.run();
    await $('#import-errors-modal .confirm-btn').click();
    assert.deepEqual(await ledger(api, data.html), ['2026-03-10 -1234.56 Caffè Roma']);
    await load('tab-separated.xls', 'Sheet tab');
    await it.run();
    assert.deepEqual(await ledger(api, data.tab), ['2026-03-10 -1.50 Caffè']);
});

app.feature('a locked spreadsheet says so, a broken file is refused', ['import.spreadsheet', 'import.ofx', 'import.camt'], async ({ view, $, toast, expectHttp, settle }) => {
    await view('import');
    expectHttp(400, '/import/upload');
    const refuse = async (name, content) => {
        await $('#import-file-input').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });
        const said = await toast(/./);
        await settle();
        assert.equal(await $('#import-step-1.active').count(), 1, name);
        return said;
    };
    assert.match(await refuse('locked.xlsx', sheet('encrypted.xlsx')), /password/i);
    await refuse('broken.xml', '<Document><BkTo');
    await refuse('broken.pdf', '%PDF-1.4');
});

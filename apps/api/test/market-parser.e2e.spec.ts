import { readXlsx, excelSerialToText } from '../src/modules/market/xlsx';
import { locateOrdersSheet, readOrders, normHeader, paymentKey, statusKey, toWallMinutes, positionKey } from '../src/modules/market/columns';
import { classifyText, governorateOf, normAr } from '../src/modules/market/areas';
import { assignArea, reasonGroup, isDuplicateReason } from '../src/modules/market/analysis';
import { sheetsFromFile } from '../src/modules/market/market.service';
import { DomainError } from '../src/common/errors';
import { AR_HEADERS, buildCsv, buildXlsx, handOrders, serial, zip } from './market-factories';

/** Market studies: file reading, header aliasing, errors and area classification (no database needed). */
describe('Market — XLSX reader', () => {
  it('reads shared strings (rich runs, phonetic runs skipped), inline strings, formula strings, numbers, booleans and date cells', () => {
    const buf = buildXlsx([
      { name: 'Notes', rows: [['hello']] },
      {
        name: 'Orders',
        rows: [
          ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
          [{ rich: ['التجمع ', 'الخامس'] }, { inline: 'Inline & <ok>' }, { formulaStr: 'calc' }, 1234.5, true, { date: serial('2026-11-02T10:30:00') }, { date: Math.floor(serial('2026-11-03T00:00:00')) }],
        ],
      },
    ]);
    const sheets = readXlsx(buf);
    expect(sheets.map((s) => s.name)).toEqual(['Notes', 'Orders']);
    expect(sheets[1].rows[1]).toEqual(['التجمع الخامس', 'Inline & <ok>', 'calc', 1234.5, true, '2026-11-02 10:30', '2026-11-03']);
  });

  it('reads stored (uncompressed) entries and keeps column positions when cells are skipped', () => {
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c><c r="C1"><v>3</v></c></row></sheetData></worksheet>';
    const buf = zip({
      'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="/xl/worksheets/s.xml"/></Relationships>',
      'xl/worksheets/s.xml': sheet,
    }, { store: ['xl/worksheets/s.xml'] });
    expect(readXlsx(buf)[0].rows[0]).toEqual(['x', null, 3]);
  });

  it('converts Excel serials (1900 and 1904 systems)', () => {
    expect(excelSerialToText(46328.4375)).toBe('2026-11-02 10:30');
    expect(excelSerialToText(46328 - 1462, true)).toBe('2026-11-02');
  });

  it('rejects a file that is not a workbook with MARKET_FILE_UNSUPPORTED', () => {
    const err = (() => { try { sheetsFromFile({ buffer: Buffer.from('PK\x03\x04garbage'), originalname: 'orders.xlsx', size: 12 }); } catch (e) { return e; } })() as DomainError;
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe('MARKET_FILE_UNSUPPORTED');
    const pdf = (() => { try { sheetsFromFile({ buffer: Buffer.from('%PDF'), originalname: 'orders.pdf', size: 4 }); } catch (e) { return e; } })() as DomainError;
    expect(pdf.code).toBe('MARKET_FILE_UNSUPPORTED');
  });
});

describe('Market — orders sheet, header aliases and errors', () => {
  it('finds the orders sheet by its Arabic headers among other sheets and reads every order', () => {
    const sheets = readXlsx(buildXlsx([
      { name: 'Summary', rows: [['المحافظة', 'المنطقة', 'آخر 7 أيام'], ['القاهرة', 'كل المحافظة', 3]] },
      { name: 'كل الطلبات', rows: handOrders() },
      { name: 'المتأخرة الآن', rows: [['رقم الطلب', 'محاولات فاشلة', 'آخر سبب'], ['#5', 1, 'العميل مش بيرد على التليفون'], ['#6', 0, null]] },
    ]));
    const r = readOrders(sheets, 1000);
    expect(r.sheetName).toBe('كل الطلبات');
    expect(r.overdueSheetName).toBe('المتأخرة الآن');
    expect(r.orders).toHaveLength(10);
    const o5 = r.orders.find((o) => o.no === '#5')!;
    expect(o5).toMatchObject({ status: 'OPEN', late: true, lateDays: 10, position: 'OFD', courier: 'بروزون (الشركة)', attempts: 1, lastReason: 'العميل مش بيرد على التليفون', totalCents: 120000, feeCents: 6000 });
    expect(r.orders.find((o) => o.no === '#1')).toMatchObject({ status: 'DELIVERED', late: false, payment: 'COD', day: '2026-11-02', hour: 10 });
    expect(r.orders.find((o) => o.no === '#7')!.status).toBe('PENDING');
    expect(r.orders.find((o) => o.no === '#3')!.status).toBe('CANCELLED');
  });

  it('reads a similar English CSV export (header aliases, other date format)', () => {
    const csv = buildCsv([
      ['Order Number', 'Created At', 'Shipping Province', 'Status', 'Payment Method', 'Shipping', 'Total', 'Delivered At', 'Address', 'Notes'],
      ['1001', '02/11/2026 10:00 pm', 'Cairo', 'Delivered', 'Cash on Delivery', '75', '1,250.50', '04/11/2026 09:00', 'Rehab City gate 6', ''],
      ['1002', '2026-11-03T08:00:00Z', 'Giza', 'Cancelled', 'Credit Card', '75', '800', '', '', 'beside Mall of Arabia'],
    ]);
    const r = readOrders(sheetsFromFile({ buffer: csv, originalname: 'shopify.csv', size: csv.length }), 1000);
    expect(r.orders).toHaveLength(2);
    expect(r.orders[0]).toMatchObject({ no: '1001', day: '2026-11-02', hour: 22, status: 'DELIVERED', payment: 'COD', totalCents: 125050, late: null });
    expect(r.orders[1]).toMatchObject({ status: 'CANCELLED', payment: 'CARD', day: '2026-11-03', hour: 10 }); // 08:00 UTC = 10:00 Cairo
    expect(r.columns).toEqual(expect.arrayContaining(['orderNo', 'createdAt', 'governorate', 'status', 'paymentMethod', 'fee', 'total', 'deliveredAt', 'address', 'notes']));
  });

  it('MARKET_MISSING_COLUMNS lists the missing columns; MARKET_NO_ORDERS_SHEET when nothing looks like orders', () => {
    const missing = readXlsx(buildXlsx([{ name: 'Orders', rows: [['Order', 'Date', 'Governorate', 'Address'], ['1', '2026-11-01', 'Cairo', 'x']] }]));
    const e1 = (() => { try { locateOrdersSheet(missing); } catch (e) { return e; } })() as DomainError;
    expect(e1.code).toBe('MARKET_MISSING_COLUMNS');
    expect((e1.details as { missing: string[] }).missing).toEqual(['status', 'total']);
    const nothing = readXlsx(buildXlsx([{ name: 'Budget', rows: [['Item', 'Cost'], ['Rent', 5]] }]));
    const e2 = (() => { try { locateOrdersSheet(nothing); } catch (e) { return e; } })() as DomainError;
    expect(e2.code).toBe('MARKET_NO_ORDERS_SHEET');
  });

  it('normalises headers and values', () => {
    expect(normHeader('متأخر الآن؟')).toBe(normHeader('متاخر الان'));
    expect(normHeader('الإجمالي (ج.م)')).toBe('الاجمالي');
    expect(statusKey('مؤكَّد — لم يُسلَّم بعد')).toBe('OPEN');
    expect(statusKey('ملغى')).toBe('CANCELLED');
    expect(statusKey('Fulfilled')).toBe('DELIVERED');
    expect(paymentKey('STORE_CREDIT')).toBe('OTHER');
    expect(paymentKey('valU')).toBe('VALU');
    expect(positionKey('تعذّر التسليم — مع المندوب')).toBe('FAILED');
    expect(positionKey('لم تُسنَد إلى مندوب')).toBe('UNASSIGNED');
    expect(toWallMinutes('٢٠٢٦-١١-٠٢ ١٠:٠٠')).toBe(Date.UTC(2026, 10, 2, 10, 0) / 60_000);
  });
});

describe('Market — area classification', () => {
  const zones: never[] = [];
  const area = (o: Partial<{ governorate: string; area: string; city: string; district: string; address: string; notes: string }>) =>
    assignArea({ governorate: '', area: '', city: '', district: '', address: '', notes: '', ...o }, zones);

  it.each([
    ['التجمع الخامس، النرجس عمارات', 'fifth-settlement'],
    ['el tagamo3 el 5ames, 90 street', 'fifth-settlement'],
    ['Madinaty B12', 'madinaty'],
    ['مدينتي المرحلة الثانية', 'madinaty'],
    ['الرحاب ٢ مجموعة ١٠٥', 'rehab'],
    ['El Shorouk city', 'shorouk'],
    ['العبور الحي التاسع', 'obour'],
    ['madinet nasr, abbas el akkad', 'nasr-city'],
    ['مصر الجديدة - الكوربة', 'heliopolis'],
    ['٦ أكتوبر الحي الثاني', 'october'],
    ['6th of October, Hosary', 'october'],
    ['حدائق أكتوبر', 'october-gardens'],
    ['Sheikh Zayed, Beverly Hills', 'zayed'],
    ['فيصل محطة الطالبية', 'haram'],
    ['Mohandessin, Shehab st', 'dokki'],
    ['المعادي دجلة', 'maadi'],
    ['حلوان ١٥ مايو', 'helwan'],
    ['zamalek 26 july', 'downtown'],
    ['شبرا الخيمة بهتيم', 'shubra-kheima'],
  ])('%s → %s', (text, key) => {
    expect(classifyText(text)?.key).toBe(key);
  });

  it('uses the given area unless it is unset, then the address, then the notes', () => {
    expect(area({ governorate: 'القاهرة', area: 'مدينة نصر', address: 'التجمع' })).toMatchObject({ source: 'given', area: { key: 'nasr-city' } });
    expect(area({ governorate: 'القاهرة', area: 'غير محددة', address: 'التجمع الخامس' })).toMatchObject({ source: 'dictionary', area: { key: 'fifth-settlement' } });
    expect(area({ governorate: 'القاهرة', area: 'غير محددة', address: 'عمارة 4', notes: 'بجوار سيتي ستارز' })).toMatchObject({ source: 'notes', area: { key: 'nasr-city' } });
    expect(area({ governorate: 'القاهرة', area: '', address: 'شقة 3' })).toMatchObject({ source: 'unknown', area: { key: 'unknown-cai', cluster: 'unknown' } });
  });

  it('outside Greater Cairo the governorate is the area (all 27 governorates, Arabic or English)', () => {
    expect(area({ governorate: 'الإسكندرية', address: 'التجمع' })).toMatchObject({ source: 'outside', area: { key: 'gov-alx', cluster: 'alexandria' } });
    expect(area({ governorate: 'Dakahlia' })).toMatchObject({ area: { key: 'gov-dk', cluster: 'other-governorates', nameEn: 'Dakahlia' } });
    expect(governorateOf('اسوان')?.code).toBe('ASN');
    expect(governorateOf('Port Said')?.code).toBe('PTS');
    expect(normAr('أَسْوان ٢')).toBe('اسوان 2');
  });

  it('falls back to GoTurtle network zones (detectZone) but not on a bare governorate name', () => {
    const net = [{ id: 'z1', code: 'CAI-SHERATON', nameEn: 'Sheraton & Nozha', nameAr: 'شيراتون والنزهة', keywords: ['airport', 'el nozha'], centerLat: 30.1, centerLng: 31.37, cityCode: 'CAI', hubCode: 'HUB-NSR' },
      { id: 'z2', code: 'GIZ-GIZA', nameEn: 'Giza & Haram', nameAr: 'الجيزة والهرم', keywords: ['giza'], centerLat: 30.01, centerLng: 31.2, cityCode: 'GIZ', hubCode: 'HUB-GIZ' }];
    expect(assignArea({ governorate: 'Cairo', area: '', city: '', district: '', address: 'near the airport road', notes: '' }, net)).toMatchObject({ source: 'network', area: { key: 'heliopolis' } });
    expect(assignArea({ governorate: 'Giza', area: '', city: 'Giza', district: '', address: 'building 4', notes: '' }, net)).toMatchObject({ source: 'unknown' });
  });

  it('groups last-attempt reasons and spots duplicate cancellations', () => {
    expect(reasonGroup('العميل ملغي الطلب', 1)).toBe('cancelled');
    expect(reasonGroup(null, 0)).toBe('noAttempt');
    expect(reasonGroup('العميل مش بيرد على التليفون', 1)).toBe('noAnswer');
    expect(reasonGroup('العنوان غلط أو ناقص', 1)).toBe('address');
    expect(reasonGroup('العميل طلب ميعاد تاني', 1)).toBe('anotherDay');
    expect(reasonGroup('قطعه تالفه', 1)).toBe('other');
    expect(isDuplicateReason('العميل ملغي الطلب يوجد اوردر تاني')).toBe(true);
    expect(isDuplicateReason('العميل ملغي الطلب')).toBe(false);
  });

  it('keeps the Arabic headers of the reference export recognised', () => {
    const sheets = readXlsx(buildXlsx([{ name: 'o', rows: [AR_HEADERS, handOrders()[1]] }]));
    expect(locateOrdersSheet(sheets).columns.size).toBe(AR_HEADERS.length);
  });
});

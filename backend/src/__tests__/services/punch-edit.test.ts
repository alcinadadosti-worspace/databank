import { mergeEditedPunches, punchOrderError } from '../../services/punch-edit';

const day = (a: string | null, b: string | null, c: string | null, d: string | null) => ({ punch_1: a, punch_2: b, punch_3: c, punch_4: d });

describe('mergeEditedPunches', () => {
  const loaded = day('08:05', '12:00', null, null);
  const now = day('08:05', '12:00', '13:36', null); // the sync brought the return meanwhile

  it('keeps the punch the sync brought while the page was open', () => {
    expect(mergeEditedPunches(now, day('08:00', '12:00', null, null), loaded)).toEqual(day('08:00', '12:00', '13:36', null));
  });
  it('a field the person emptied is really cleared', () => {
    expect(mergeEditedPunches(now, day('08:05', null, '13:36', null), now)).toEqual(day('08:05', null, '13:36', null));
  });
  it('an older page (no original) keeps the previous behaviour, and a day without record works', () => {
    expect(mergeEditedPunches(now, day('08:00', '', null, null), undefined)).toEqual(day('08:00', null, null, null));
    expect(mergeEditedPunches(undefined, day('08:00', null, null, '18:00'), day(null, null, null, null))).toEqual(day('08:00', null, null, '18:00'));
  });
});

describe('punchOrderError', () => {
  it('refuses punches out of order', () => {
    expect(punchOrderError(day('08:00', '12:00', '18:00', '13:36'), day('08:00', '12:00', '18:00', null))).toContain('13:36');
    expect(punchOrderError(day('8:00', '12:00', null, '18:00'), null)).toBeNull();
  });
  it('an old out-of-order day can still get a reason written', () => {
    const old = day('08:00', '12:00', '18:00', '13:36');
    expect(punchOrderError(old, old)).toBeNull();
  });
});

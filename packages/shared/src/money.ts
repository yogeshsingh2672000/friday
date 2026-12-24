/** Money formulas, shared so that what Friday says and what the sliders show cannot differ. */
export type CalcName = 'emi' | 'sip' | 'deposit' | 'gst' | 'income_tax' | 'currency' | 'rent_or_buy';

export interface CalcInput {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  start: number;
  unit: '₹' | '%' | 'years' | '';
}

export interface CalcResult {
  label: string;
  value: number;
  unit: '₹' | '%' | '';
  main?: boolean;
}

export interface Calc {
  title: string;
  note?: string;
  inputs: CalcInput[];
  run(v: Record<string, number>): CalcResult[];
}

type Slab = [upTo: number, rate: number];
const NEW_SLABS: Slab[] = [[4e5, 0], [8e5, 5], [12e5, 10], [16e5, 15], [20e5, 20], [24e5, 25], [Infinity, 30]];
const OLD_SLABS: Slab[] = [[2.5e5, 0], [5e5, 5], [10e5, 20], [Infinity, 30]];

function slabTax(income: number, slabs: Slab[]): number {
  let tax = 0;
  let from = 0;
  for (const [upTo, rate] of slabs) {
    if (income > from) tax += ((Math.min(income, upTo) - from) * rate) / 100;
    from = upTo;
  }
  return tax;
}

/** Tax with surcharge; just above a limit the extra tax never exceeds the extra income. */
function withSurcharge(income: number, slabs: Slab[], levels: Array<[over: number, rate: number]>): number {
  const at = levels.filter(([over]) => income > over).at(-1);
  if (!at) return slabTax(income, slabs);
  const [limit, rate] = at;
  return Math.min(slabTax(income, slabs) * (1 + rate / 100), withSurcharge(limit, slabs, levels) + income - limit);
}

/** Tax for a resident individual under 60, FY 2025-26 and 2026-27, without special-rate income. */
export function incomeTax(gross: number, deductions: number, salaried: boolean): { newRegime: number; oldRegime: number } {
  const forNew = Math.max(0, gross - (salaried ? 75_000 : 0));
  let fresh = withSurcharge(forNew, NEW_SLABS, [[50e5, 10], [1e7, 15], [2e7, 25]]);
  if (forNew <= 12e5) fresh = 0;
  else fresh = Math.min(fresh, forNew - 12e5);
  const forOld = Math.max(0, gross - (salaried ? 50_000 : 0) - deductions);
  const old = forOld <= 5e5 ? 0 : withSurcharge(forOld, OLD_SLABS, [[50e5, 10], [1e7, 15], [2e7, 25], [5e7, 37]]);
  return { newRegime: Math.round(fresh * 1.04), oldRegime: Math.round(old * 1.04) };
}

export function emi(amount: number, yearlyRate: number, months: number): number {
  const r = yearlyRate / 1200;
  if (r === 0) return amount / months;
  const f = (1 + r) ** months;
  return (amount * r * f) / (f - 1);
}

/** Value of a monthly investment made at the start of each month, raised once a year. */
function sipValue(monthly: number, yearlyRate: number, years: number, raise = 0): { value: number; invested: number } {
  const r = yearlyRate / 1200;
  let value = 0;
  let invested = 0;
  for (let m = 0; m < Math.round(years * 12); m++) {
    const pay = monthly * (1 + raise / 100) ** Math.floor(m / 12);
    invested += pay;
    value = (value + pay) * (1 + r);
  }
  return { value, invested };
}

const rupees = (key: string, label: string, min: number, max: number, step: number, start: number): CalcInput => ({ key, label, min, max, step, start, unit: '₹' });
const percent = (key: string, label: string, max: number, start: number): CalcInput => ({ key, label, min: 0, max, step: 0.1, start, unit: '%' });
const years = (start: number, max = 30): CalcInput => ({ key: 'years', label: 'For', min: 1, max, step: 1, start, unit: 'years' });

export const CALCS: Record<CalcName, Calc> = {
  emi: {
    title: 'Loan EMI',
    inputs: [rupees('amount', 'Loan', 10_000, 2e7, 10_000, 20e5), percent('rate', 'Interest a year', 30, 9), years(10)],
    run: ({ amount, rate, years: y }) => {
      const monthly = emi(amount!, rate!, y! * 12);
      return [
        { label: 'Every month', value: monthly, unit: '₹', main: true },
        { label: 'Interest in total', value: monthly * y! * 12 - amount!, unit: '₹' },
        { label: 'You pay in total', value: monthly * y! * 12, unit: '₹' },
      ];
    },
  },
  sip: {
    title: 'Monthly investment (SIP)',
    note: 'The return is an assumption, not a promise.',
    inputs: [rupees('monthly', 'Each month', 500, 2e5, 500, 10_000), percent('rate', 'Return a year', 25, 12), years(15), percent('raise', 'Raise it each year by', 25, 0)],
    run: ({ monthly, rate, years: y, raise }) => {
      const { value, invested } = sipValue(monthly!, rate!, y!, raise);
      return [
        { label: 'Worth at the end', value, unit: '₹', main: true },
        { label: 'You put in', value: invested, unit: '₹' },
        { label: 'Growth', value: value - invested, unit: '₹' },
      ];
    },
  },
  deposit: {
    title: 'Fixed deposit',
    note: 'Interest is added every three months, as banks usually do. Tax is not included.',
    inputs: [rupees('amount', 'Deposit', 1000, 1e7, 1000, 1e5), percent('rate', 'Interest a year', 15, 7), years(5, 20)],
    run: ({ amount, rate, years: y }) => {
      const value = amount! * (1 + rate! / 400) ** (4 * y!);
      return [
        { label: 'Worth at the end', value, unit: '₹', main: true },
        { label: 'Interest earned', value: value - amount!, unit: '₹' },
      ];
    },
  },
  gst: {
    title: 'GST',
    inputs: [rupees('amount', 'Amount', 1, 1e7, 1, 1000), { key: 'rate', label: 'GST rate', min: 0, max: 40, step: 1, start: 18, unit: '%' }, { key: 'included', label: 'Already included (1 = yes)', min: 0, max: 1, step: 1, start: 0, unit: '' }],
    run: ({ amount, rate, included }) => {
      const base = included ? amount! / (1 + rate! / 100) : amount!;
      return [
        { label: 'With GST', value: base * (1 + rate! / 100), unit: '₹', main: true },
        { label: 'GST', value: (base * rate!) / 100, unit: '₹' },
        { label: 'Without GST', value: base, unit: '₹' },
      ];
    },
  },
  income_tax: {
    title: 'Income tax, FY 2026-27',
    note: 'Resident under 60, slabs as of Budget 2026 (same as FY 2025-26). Capital gains and other special rates are not included. Check with a professional before filing.',
    inputs: [rupees('income', 'Income a year', 0, 1e7, 10_000, 15e5), rupees('deductions', 'Deductions (old regime)', 0, 1e6, 5000, 1.5e5), { key: 'salaried', label: 'Salaried (1 = yes)', min: 0, max: 1, step: 1, start: 1, unit: '' }],
    run: ({ income, deductions, salaried }) => {
      const t = incomeTax(income!, deductions!, salaried === 1);
      const better = t.newRegime <= t.oldRegime;
      return [
        { label: 'New regime', value: t.newRegime, unit: '₹', main: better },
        { label: 'Old regime', value: t.oldRegime, unit: '₹', main: !better },
        { label: `Saved by choosing the ${better ? 'new' : 'old'} one`, value: Math.abs(t.newRegime - t.oldRegime), unit: '₹' },
      ];
    },
  },
  currency: {
    title: 'Currency',
    inputs: [{ key: 'amount', label: 'Amount', min: 1, max: 1e6, step: 1, start: 100, unit: '' }, { key: 'rate', label: 'Exchange rate', min: 0.0001, max: 1000, step: 0.0001, start: 1, unit: '' }],
    run: ({ amount, rate }) => [{ label: 'Converted', value: amount! * rate!, unit: '', main: true }],
  },
  rent_or_buy: {
    title: 'Rent or buy',
    note: 'If you rent, the down payment and any monthly saving are invested. Repairs and tax benefits are left out.',
    inputs: [
      rupees('price', 'Home price', 5e5, 1e8, 1e5, 80e5), { key: 'down', label: 'Down payment', min: 10, max: 100, step: 1, start: 20, unit: '%' },
      percent('rate', 'Loan interest', 15, 8.5), years(20), rupees('rent', 'Rent a month', 1000, 5e5, 500, 20_000),
      percent('rentGrowth', 'Rent rises a year', 15, 6), percent('priceGrowth', 'Home price rises a year', 15, 5), percent('returns', 'Return if invested', 20, 10),
    ],
    run: ({ price, down, rate, years: y, rent, rentGrowth, priceGrowth, returns }) => {
      const deposit = (price! * down!) / 100;
      const monthly = price! > deposit ? emi(price! - deposit, rate!, y! * 12) : 0;
      const r = returns! / 1200;
      let renter = deposit;
      let buyer = 0;
      for (let m = 0; m < y! * 12; m++) {
        const gap = monthly - rent! * (1 + rentGrowth! / 100) ** Math.floor(m / 12);
        renter = renter * (1 + r) + Math.max(0, gap);
        buyer = buyer * (1 + r) + Math.max(0, -gap);
      }
      const home = price! * (1 + priceGrowth! / 100) ** y! + buyer;
      return [
        { label: 'You own if you buy', value: home, unit: '₹', main: home >= renter },
        { label: 'You own if you rent', value: renter, unit: '₹', main: renter > home },
        { label: 'EMI', value: monthly, unit: '₹' },
      ];
    },
  },
};

/** Fill in what is missing and keep every value inside its limits. */
export function calcValues(calc: CalcName, given: Record<string, number> = {}): Record<string, number> {
  return Object.fromEntries(
    CALCS[calc].inputs.map((i) => {
      const v = given[i.key];
      return [i.key, typeof v === 'number' && Number.isFinite(v) ? Math.max(i.min, v) : i.start];
    }),
  );
}

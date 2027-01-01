const test = require('node:test');
const assert = require('node:assert/strict');

const propertiesRepo = require('../src/repositories/properties.repository');
const PropertiesService = require('../src/services/properties.service');

const { deriveLoanState } = PropertiesService;

test('deriveLoanState separates $1 Duke interest from spouse-rented property unpaid fees', () => {
  const result = deriveLoanState({
    userState: { unpaid_fees: '1.00', loan_balance: '40.00' },
    loanLogs: [
      {
        log_id: 'fee_inc_jan1',
        timestamp: 1798808279,
        log_code: 6203,
        title: 'Loan fees increase',
        data_payload: { fee_applied: 1, fee_balance: 1 }
      },
      {
        log_id: 'fee_pay_dec25',
        timestamp: 1798239573,
        log_code: 6204,
        title: 'Loan fees pay',
        data_payload: { fee_paid: 1, fee_balance: 0 }
      },
      {
        log_id: 'loan_inc_dec18',
        timestamp: 1797598321,
        log_code: 6200,
        title: 'Loan increase',
        data_payload: { received: 40, loan_balance: 40 }
      }
    ],
    rawLiveUnpaidFees: 1
  });

  assert.equal(result.propertyUnpaidFees, 0);
  assert.deepEqual(result.loan, {
    has_active_loan: true,
    principal: 40,
    unpaid_interest: 1,
    total_owed: 41,
    last_loan_event_at: 1797598321,
    last_loan_title: 'Loan increase',
    last_fee_event_at: 1798808279,
    last_fee_title: 'Loan fees increase',
    last_fee_amount: 1,
    source: 'live'
  });
});

test('deriveLoanState subtracts only unpaid loan interest from combined property + loan fees', () => {
  const result = deriveLoanState({
    userState: { unpaid_fees: '705001.00', loan_balance: null },
    loanLogs: [
      {
        log_id: 'fee_inc',
        timestamp: 1798808279,
        log_code: 6203,
        title: 'Loan fees increase',
        data_payload: { fee_applied: 1, fee_balance: 1 }
      },
      {
        log_id: 'loan_inc',
        timestamp: 1797598321,
        log_code: 6200,
        title: 'Loan increase',
        data_payload: { received: 40, loan_balance: 40 }
      }
    ],
    rawLiveUnpaidFees: 705001
  });

  assert.equal(result.propertyUnpaidFees, 705000);
  assert.equal(result.loan.has_active_loan, true);
  assert.equal(result.loan.principal, 40);
  assert.equal(result.loan.unpaid_interest, 1);
  assert.equal(result.loan.total_owed, 41);
  assert.equal(result.loan.source, 'logs');
});

test('deriveLoanState keeps banner active when loan principal > 0 and interest is cleared', () => {
  const result = deriveLoanState({
    userState: { unpaid_fees: '0.00', loan_balance: '40.00' },
    loanLogs: [
      {
        log_id: 'fee_pay',
        timestamp: 1798239573,
        log_code: 6204,
        title: 'Loan fees pay',
        data_payload: { fee_paid: 1, fee_balance: 0 }
      }
    ],
    rawLiveUnpaidFees: 0
  });

  assert.equal(result.propertyUnpaidFees, 0);
  assert.equal(result.loan.has_active_loan, true);
  assert.equal(result.loan.principal, 40);
  assert.equal(result.loan.unpaid_interest, 0);
  assert.equal(result.loan.total_owed, 40);
});

test('deriveLoanState caps stale unpaid loan fee log when live unpaidfees is 0', () => {
  const result = deriveLoanState({
    userState: { unpaid_fees: '0.00', loan_balance: '40.00' },
    loanLogs: [
      {
        log_id: 'stale_fee_inc',
        timestamp: 1798808279,
        log_code: 6203,
        title: 'Loan fees increase',
        data_payload: { fee_applied: 1, fee_balance: 1 }
      }
    ],
    rawLiveUnpaidFees: 0
  });

  assert.equal(result.propertyUnpaidFees, 0);
  assert.equal(result.loan.unpaid_interest, 0);
  assert.equal(result.loan.total_owed, 40);
});

test('deriveLoanState hides banner when loan and interest are both 0', () => {
  const result = deriveLoanState({
    userState: { unpaid_fees: '0.00', loan_balance: '0.00' },
    loanLogs: [
      {
        log_id: 'loan_pay',
        timestamp: 1798809000,
        log_code: 6201,
        title: 'Loan pay',
        data_payload: { paid: 40, loan_balance: 0 }
      },
      {
        log_id: 'fee_pay',
        timestamp: 1798809000,
        log_code: 6204,
        title: 'Loan fees pay',
        data_payload: { fee_paid: 1, fee_balance: 0 }
      }
    ],
    rawLiveUnpaidFees: 0
  });

  assert.equal(result.propertyUnpaidFees, 0);
  assert.equal(result.loan.has_active_loan, false);
  assert.equal(result.loan.principal, 0);
  assert.equal(result.loan.unpaid_interest, 0);
  assert.equal(result.loan.total_owed, 0);
});

test('deriveLoanState handles same-second loan events without clobbering fields', () => {
  const result = deriveLoanState({
    userState: null,
    loanLogs: [
      {
        log_id: 'loan_inc',
        timestamp: 1797598321,
        log_code: 6200,
        title: 'Loan increase',
        data_payload: { received: 40, loan_balance: 40 }
      },
      {
        log_id: 'fee_inc',
        timestamp: 1797598321,
        log_code: 6203,
        title: 'Loan fees increase',
        data_payload: { fee_applied: 1, fee_balance: 1 }
      }
    ],
    rawLiveUnpaidFees: 1
  });

  assert.equal(result.propertyUnpaidFees, 0);
  assert.equal(result.loan.principal, 40);
  assert.equal(result.loan.unpaid_interest, 1);

  const sameSecondPay = deriveLoanState({
    userState: null,
    loanLogs: [
      {
        log_id: 'fee_inc',
        timestamp: 1797598321,
        log_code: 6203,
        title: 'Loan fees increase',
        data_payload: { fee_applied: 1, fee_balance: 1 }
      },
      {
        log_id: 'fee_pay',
        timestamp: 1797598321,
        log_code: 6204,
        title: 'Loan fees pay',
        data_payload: { fee_paid: 1, fee_balance: 0 }
      }
    ],
    rawLiveUnpaidFees: 1
  });
  assert.equal(sameSecondPay.loan.unpaid_interest, 0);
  assert.equal(sameSecondPay.propertyUnpaidFees, 1);
});

test('getPropertiesOverview returns separated loan object and property-only unpaid fees', async (t) => {
  const origCatalog = propertiesRepo.getPropertyCatalogMap;
  const origState = propertiesRepo.getUserPropertiesState;
  const origPropLogs = propertiesRepo.getPropertyLogs;
  const origLoanLogs = propertiesRepo.getLoanLogs;

  t.after(() => {
    propertiesRepo.getPropertyCatalogMap = origCatalog;
    propertiesRepo.getUserPropertiesState = origState;
    propertiesRepo.getPropertyLogs = origPropLogs;
    propertiesRepo.getLoanLogs = origLoanLogs;
  });

  const sevenDaysAgoSec = (Math.floor(Date.now() / 86400000) - 7) * 86400 + 3600;

  propertiesRepo.getPropertyCatalogMap = async () => ({
    13: { property_type: 13, name: 'Private Island', cost: 500000000, happy: 5025, base_upkeep: 100000 }
  });
  propertiesRepo.getUserPropertiesState = async () => ({
    active_property_id: 3367302,
    active_property_name: 'Private Island',
    unpaid_fees: '1.00',
    loan_balance: null,
    properties_payload: [
      {
        property_id: 3367302,
        property_type: 13,
        property_name: 'Private Island',
        status: 'Rented by their spouse',
        happy: 5025,
        upkeep: 100000,
        staff_cost: 252500,
        total_daily_upkeep: 352500
      }
    ],
    updated_at: '2027-01-01T19:13:12.000Z'
  });
  propertiesRepo.getPropertyLogs = async () => [
    {
      log_id: 'upkeep_last',
      timestamp: sevenDaysAgoSec,
      log_code: 5920,
      title: 'Property upkeep',
      data_payload: {
        property: 13,
        ownership: "spouse's rented",
        upkeep_due: 2467500,
        property_id: 3367302,
        upkeep_paid: 2467500
      }
    }
  ];
  propertiesRepo.getLoanLogs = async () => [
    {
      log_id: 'fee_inc_jan1',
      timestamp: sevenDaysAgoSec + 7 * 86400 - 1800,
      log_code: 6203,
      title: 'Loan fees increase',
      data_payload: { fee_applied: 1, fee_balance: 1 }
    },
    {
      log_id: 'loan_inc_dec18',
      timestamp: sevenDaysAgoSec - 7 * 86400,
      log_code: 6200,
      title: 'Loan increase',
      data_payload: { received: 40, loan_balance: 40 }
    }
  ];

  const overview = await PropertiesService.getPropertiesOverview('user-1');

  assert.equal(overview.summary.is_spouse_rented, true);
  assert.equal(overview.summary.raw_unpaid_fees, 1);
  assert.equal(overview.summary.property_unpaid_fees, 0);
  assert.equal(overview.summary.live_unpaid_fees, 0);
  assert.equal(overview.summary.estimated_accrued_days, 7);
  assert.equal(overview.summary.estimated_accrued_upkeep, 2467500);
  assert.deepEqual(overview.loan, {
    has_active_loan: true,
    principal: 40,
    unpaid_interest: 1,
    total_owed: 41,
    last_loan_event_at: sevenDaysAgoSec - 7 * 86400,
    last_loan_title: 'Loan increase',
    last_fee_event_at: sevenDaysAgoSec + 7 * 86400 - 1800,
    last_fee_title: 'Loan fees increase',
    last_fee_amount: 1,
    source: 'logs'
  });
});

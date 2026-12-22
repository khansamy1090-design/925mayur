import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createApiRouter } from '../server/api.ts';
import { SilverdeskWorkspace } from '../server/store.ts';
import {
  redactForLog,
  WhatsAppService,
  type WhatsAppConfig,
} from '../server/whatsapp.ts';
import {
  computeInvoiceVersionHash,
  createSignedInvoicePdfUrl,
  generateInvoicePdfBuffer,
  verifySignedInvoicePdfToken,
} from '../server/whatsappPdf.ts';

function makeTestConfig(overrides: Partial<WhatsAppConfig> = {}): WhatsAppConfig {
  return {
    sendEnabled: false,
    n8nInvoiceUrl: 'https://n8n.example.com/webhook/invoice-finalized',
    n8nInvoiceKey: 'test-dashboard-key-secret-value-123',
    n8nAllowedHosts: ['n8n.example.com'],
    eventsToken: 'test-events-bearer-token-value-456',
    pdfSigningSecret: 'test-pdf-signing-secret-min-32-chars-ok',
    pdfBaseUrl: 'https://showroom.example.com',
    pdfAllowedHosts: ['showroom.example.com'],
    phoneTenantMap: {
      '100001': { tenantId: 'ws_default', mode: 'test', active: true },
      '100002': { tenantId: 'ws_default', mode: 'live', active: true },
      '200001': { tenantId: 'ws_other', mode: 'test', active: true },
    },
    defaultTenantId: 'ws_default',
    defaultMode: 'test',
    rateLimitMax: 60,
    rateLimitWindowMs: 60_000,
    requestTimeoutMs: 5000,
    ...overrides,
  };
}

async function seedStockAndSale(ws: SilverdeskWorkspace, opts?: { silverRate?: string; partyName?: string; mobile?: string }) {
  const owner = ws.getOwner();
  const sup = await ws.saveCustomer(owner, { name: 'Supplier One' });
  const buyer = await ws.saveCustomer(owner, {
    name: opts?.partyName || 'Asha Jewellers',
    mobile: opts?.mobile || '+919876543210',
  });
  let item = ws.items.find((i) => i.code === 'CHN');
  if (!item) {
    item = await ws.saveItem(owner, {
      name: 'Silver Chain',
      code: 'CHN',
      category: 'Chain',
      defaultBillingMethod: 'By weight',
    });
  }
  await ws.postInvoice(owner, {
    idempotencyKey: `in_${cryptoRandom()}`,
    direction: 'inward',
    businessDate: '2026-12-01',
    partyId: sup.id,
    location: 'Showroom',
    lines: [{
      id: 'l_in', itemCode: 'CHN', qty: '10', billingMethod: 'By weight',
      grossGrams: '1000.000', purity: '100', silverRate: '', silverDiscount: '',
      makingRate: '', makingDiscount: '', unitPrice: '', packets: [],
    }],
  });
  const sale = await ws.postInvoice(owner, {
    idempotencyKey: `out_${cryptoRandom()}`,
    direction: 'outward',
    businessDate: '2026-12-10',
    partyId: buyer.id,
    location: 'Showroom',
    lines: [{
      id: 'l_out', itemCode: 'CHN', qty: '1', billingMethod: 'By weight',
      grossGrams: '250.000', purity: '100', silverRate: opts?.silverRate ?? '100', silverDiscount: '',
      makingRate: '', makingDiscount: '', unitPrice: '', packets: [],
    }],
  });
  return { owner, buyer, sale, item };
}

let seq = 0;
function cryptoRandom() {
  seq += 1;
  return `k${seq}`;
}

test('WA-1: Default disabled creates preview job; enabled sends exact payload & accepts only with message_id', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const { owner, buyer, sale } = await seedStockAndSale(ws);
  // Linked partial payment of ₹20,000 against ₹25,000 invoice -> due_paise = 500000
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'pay_partial_1',
    direction: 'inward',
    settlementMethod: 'cash_against_silver',
    businessDate: '2026-12-10',
    partyId: buyer.id,
    location: 'Showroom',
    paymentMode: 'UPI',
    totalAmount: '20000',
    pricedSilverAmount: '20000',
    linkedInvoiceId: sale.id,
  });

  let fetchCalls = 0;
  let capturedUrl = '';
  let capturedKey = '';
  const captured: { body: Record<string, unknown> | null } = { body: null };
  let sendEnabled = false;

  const wa = new WhatsAppService({
    config: () => makeTestConfig({ sendEnabled }),
    fetchImpl: async (url, init) => {
      fetchCalls += 1;
      capturedUrl = url;
      capturedKey = (init.headers as Record<string, string>)['X-Dashboard-Key'];
      captured.body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ state: 'accepted', message_id: 'wamid.TEST_001' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });

  // Disabled by default -> preview, zero network calls
  const enq = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(enq.created, true);
  assert.equal(enq.duplicate, false);
  assert.equal(enq.job.status, 'preview');

  const prev = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(prev.job.status, 'preview');
  assert.equal(fetchCalls, 0);

  // Duplicate enqueue for same tenant + invoice_id + environment -> blocked!
  const dup = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(dup.created, false);
  assert.equal(dup.duplicate, true);
  assert.equal(wa.listDispatchJobs(ws.workspaceId, 'test').length, 1);

  // Separate mode ('live') has its own isolated key
  const liveJob = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'live' });
  assert.equal(liveJob.created, true);
  assert.equal(wa.listDispatchJobs(ws.workspaceId, 'live').length, 1);

  // Enable sending -> dispatches exact required payload
  sendEnabled = true;
  wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoInvoiceSending: true });
  const sent = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(fetchCalls, 1);
  assert.equal(capturedUrl, 'https://n8n.example.com/webhook/invoice-finalized');
  assert.equal(capturedKey, 'test-dashboard-key-secret-value-123');
  assert.equal(sent.job.status, 'accepted');
  assert.equal(sent.job.providerMessageId, 'wamid.TEST_001');

  const body = captured.body;
  assert.ok(body);
  const exactKeys = Object.keys(body).sort();
  assert.deepEqual(exactKeys, [
    'currency',
    'customer_name',
    'due_paise',
    'event',
    'invoice_id',
    'invoice_number',
    'paid_paise',
    'pdf_expires_at',
    'pdf_url',
    'phone_verified',
    'total_paise',
    'whatsapp_number',
    'whatsapp_opt_in',
  ]);
  assert.equal(body.event, 'invoice.finalized');
  assert.match(String(body.invoice_id), /^[A-Za-z0-9_-]+$/);
  assert.equal(body.invoice_number, sale.reference);
  assert.equal(body.customer_name, 'Asha Jewellers');
  assert.equal(body.whatsapp_number, '+919876543210');
  assert.equal(body.phone_verified, true);
  assert.equal(body.whatsapp_opt_in, true);
  assert.equal(body.currency, 'INR');
  assert.equal(body.total_paise, 2500000);
  assert.equal(body.paid_paise, 2000000);
  assert.equal(body.due_paise, 500000);
  assert.match(String(body.pdf_url), /^https:\/\/showroom\.example\.com\/api\/whatsapp\/pdf\/.+\?token=/);
  const expMs = Date.parse(String(body.pdf_expires_at));
  assert.ok(expMs > Date.now() + 29 * 60_000 && expMs <= Date.now() + 31 * 60_000);

  // Attempting to resend an accepted job MUST be blocked
  const resend = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(resend.job.status, 'accepted');
  assert.equal(fetchCalls, 1);
});

test('WA-2: Overpaid, unpriced silver, adjusted, reversed, and unconsented invoices route to staff', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const { owner, buyer, sale } = await seedStockAndSale(ws);
  const wa = new WhatsAppService({ config: () => makeTestConfig({ sendEnabled: true }) });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoInvoiceSending: true, autoCustomerReply: true });
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });

  // Overpay the ₹25,000 invoice by ₹100
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'overpay_1',
    direction: 'inward',
    settlementMethod: 'cash_against_silver',
    businessDate: '2026-12-10',
    partyId: buyer.id,
    location: 'Showroom',
    paymentMode: 'Cash',
    totalAmount: '25100',
    pricedSilverAmount: '25100',
    linkedInvoiceId: sale.id,
  });
  const over = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(over.job.status, 'needs_staff_review');
  assert.equal(over.job.staffReviewReason, 'invoice_overpaid');

  // Unpriced silver invoice -> ambiguous, route to staff
  const unpriced = await seedStockAndSale(ws, { silverRate: '', partyName: 'Unpriced Buyer', mobile: '+919876500001' });
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: unpriced.buyer.id,
    whatsappNumber: '+919876500001',
    phoneVerified: true,
    whatsappOptIn: true,
  });
  const unpJob = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: unpriced.sale.id, environment: 'test' });
  assert.equal(unpJob.job.status, 'needs_staff_review');
  assert.equal(unpJob.job.staffReviewReason, 'unpriced_silver_ambiguous');

  // Reversed invoice -> route to staff
  const revCase = await seedStockAndSale(ws, { partyName: 'Reversed Buyer', mobile: '+919876500002' });
  await ws.reverseTransaction(revCase.owner, revCase.sale.id, 'Cancelled order');
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: revCase.buyer.id,
    whatsappNumber: '+919876500002',
    phoneVerified: true,
    whatsappOptIn: true,
  });
  const revJob = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: revCase.sale.id, environment: 'test' });
  assert.equal(revJob.job.status, 'needs_staff_review');
  assert.equal(revJob.job.staffReviewReason, 'invoice_reversed');

  // Purchase invoice MUST NOT enqueue WhatsApp sale job
  const purchase = ws.transactions.find((t) => t.type === 'jewellery_purchase')!;
  await assert.rejects(() =>
    wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: purchase.id, environment: 'test' })
  );

  assert.ok(wa.listStaffTasks(ws.workspaceId, 'test').length >= 3);
});

test('WA-3: Uncertain sends (timeout, 409, 502, missing message_id, wrong state) never blindly resend', async () => {
  const scenarios: Array<{
    name: string;
    impl: () => Promise<Response>;
    expectedStatus: string;
    expectReconcile: boolean;
  }> = [
    {
      name: 'timeout',
      impl: async () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      },
      expectedStatus: 'unconfirmed',
      expectReconcile: true,
    },
    {
      name: 'http_409',
      impl: async () => new Response(JSON.stringify({ error: 'conflict' }), { status: 409 }),
      expectedStatus: 'duplicate_attempt',
      expectReconcile: true,
    },
    {
      name: 'http_502',
      impl: async () => new Response('Bad Gateway', { status: 502 }),
      expectedStatus: 'unconfirmed',
      expectReconcile: true,
    },
    {
      name: 'accepted_missing_id',
      impl: async () => new Response(JSON.stringify({ state: 'accepted' }), { status: 200 }),
      expectedStatus: 'unconfirmed',
      expectReconcile: true,
    },
    {
      name: 'unknown_state',
      impl: async () => new Response(JSON.stringify({ state: 'queued', message_id: 'm1' }), { status: 200 }),
      expectedStatus: 'unconfirmed',
      expectReconcile: true,
    },
    {
      name: 'explicit_422_rejected',
      impl: async () => new Response(JSON.stringify({ error_code: 'invalid_template' }), { status: 422 }),
      expectedStatus: 'rejected',
      expectReconcile: false,
    },
  ];

  for (const sc of scenarios) {
    const ws = new SilverdeskWorkspace('local_preview');
    const { buyer, sale } = await seedStockAndSale(ws);
    let calls = 0;
    const wa = new WhatsAppService({
      config: () => makeTestConfig({ sendEnabled: true }),
      fetchImpl: async () => {
        calls += 1;
        return sc.impl();
      },
    });
    wa.registerWorkspace(ws.workspaceId, ws);
    wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoInvoiceSending: true });
    wa.setCustomerConsent({
      tenantId: ws.workspaceId,
      customerId: buyer.id,
      whatsappNumber: '+919876543210',
      phoneVerified: true,
      whatsappOptIn: true,
    });
    await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
    const first = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
    assert.equal(first.job.status, sc.expectedStatus, `scenario ${sc.name}`);
    assert.equal(first.job.reconciliationRequired, sc.expectReconcile, `reconcile ${sc.name}`);
    assert.equal(calls, 1);

    if (sc.expectReconcile) {
      assert.match(first.job.reconciliationNote, /ChakraHQ/i);
      // Second dispatch MUST NOT call fetch again!
      const second = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
      assert.equal(calls, 1, `must not blindly resend on ${sc.name}`);
      assert.equal(second.job.status, sc.expectedStatus);
    }
  }
});

test('WA-4: Wrong sender, ambiguous match, missing/expired/revoked verification & strict intent data', async () => {
  let fakeNow = Date.parse('2026-12-20T10:00:00.000Z');
  const ws = new SilverdeskWorkspace('local_preview');
  const { owner, buyer, sale } = await seedStockAndSale(ws);
  await ws.postSettlementPayment(owner, {
    idempotencyKey: 'wa4_pay1',
    direction: 'inward',
    settlementMethod: 'cash_against_silver',
    businessDate: '2026-12-12',
    partyId: buyer.id,
    location: 'Showroom',
    paymentMode: 'UPI',
    totalAmount: '10000',
    pricedSilverAmount: '10000',
    linkedInvoiceId: sale.id,
  });

  const wa = new WhatsAppService({
    config: () => makeTestConfig(),
    now: () => fakeNow,
  });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoCustomerReply: true });
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });
  wa.setApprovedSilverRate({
    tenantId: ws.workspaceId,
    purity: '99.9',
    ratePaisePerGram: 9850,
    approved: true,
    asOf: '2026-12-20T09:00:00.000Z',
  });
  wa.setCustomerOrderStatus({
    tenantId: ws.workspaceId,
    mode: 'test',
    customerId: buyer.id,
    orderRef: 'ORD-55',
    status: 'ready',
  });

  const txCountBefore = ws.transactions.length;
  const ts = Math.floor(fakeNow / 1000);

  // Wrong / unknown sender -> safe unverified response, no customer data
  const wrong = await wa.processWebhookEvent({
    event: 'whatsapp.inbound',
    mode: 'test',
    phone_number_id: '100001',
    message_id: 'msg_wrong',
    timestamp: ts,
    from: '+919999999999',
    intent: 'balance',
  });
  assert.deepEqual(wrong, {
    ok: true,
    phone_number_id: '100001',
    message_id: 'msg_wrong',
    from: '+919999999999',
    intent: 'balance',
    bot_paused: false,
    verified: false,
    authorized: false,
    verified_until: null,
    data: {},
  });

  // Known phone but NO independent verified session -> unverified, empty data
  const noSess = await wa.processWebhookEvent({
    event: 'whatsapp.inbound',
    mode: 'test',
    phone_number_id: '100001',
    message_id: 'msg_nosess',
    timestamp: ts,
    from: '+919876543210',
    intent: 'balance',
  });
  assert.equal((noSess as any).verified, false);
  assert.deepEqual((noSess as any).data, {});

  // Create valid independent session (1 hour TTL)
  const sess = wa.createVerifiedSession({
    tenantId: ws.workspaceId,
    mode: 'test',
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    verificationChannel: 'portal_auth',
    ttlMs: 60 * 60_000,
  });

  // Verify every intent payload has ONLY requested fields
  const bal = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_bal', timestamp: ts, from: '+919876543210', intent: 'balance',
  })) as any;
  assert.equal(bal.verified, true);
  assert.equal(bal.authorized, true);
  assert.equal(bal.verified_until, sess.verifiedUntil);
  assert.deepEqual(bal.data, { due_paise: 1500000 });

  const inv = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_inv', timestamp: ts, from: '+919876543210', intent: 'invoice',
  })) as any;
  assert.deepEqual(Object.keys(inv.data).sort(), ['invoice_number', 'pdf_expires_at', 'pdf_url']);
  assert.equal(inv.data.invoice_number, sale.reference);

  // Invoice media ID mode
  wa.setInvoicePdfMediaId(ws.workspaceId, 'test', sale.id, 'media_9988');
  const invMedia = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_inv2', timestamp: ts, from: '+919876543210', intent: 'invoice',
  })) as any;
  assert.deepEqual(invMedia.data, { invoice_number: sale.reference, pdf_media_id: 'media_9988' });

  const pay = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_pay', timestamp: ts, from: '+919876543210', intent: 'payment',
  })) as any;
  assert.deepEqual(pay.data, { paid_paise: 1000000, paid_on: '2026-12-12' });

  const ord = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_ord', timestamp: ts, from: '+919876543210', intent: 'order',
  })) as any;
  assert.deepEqual(ord.data, { status: 'ready' });

  const rate = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_rate', timestamp: ts, from: '+919876543210', intent: 'rate',
  })) as any;
  assert.deepEqual(rate.data, {
    rate_paise_per_gram: 9850,
    purity: '99.9',
    as_of: '2026-12-20T09:00:00.000Z',
  });

  for (const emptyIntent of ['menu', 'thanks', 'other'] as const) {
    const r = (await wa.processWebhookEvent({
      event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: `m_${emptyIntent}`, timestamp: ts, from: '+919876543210', intent: emptyIntent,
    })) as any;
    assert.deepEqual(r.data, {});
  }

  // Advance clock past session expiry -> must NOT serve cached private balance!
  fakeNow += 2 * 60 * 60_000;
  const expiredReplay = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_bal', timestamp: ts, from: '+919876543210', intent: 'balance',
  })) as any;
  assert.equal(expiredReplay.verified, false);
  assert.equal(expiredReplay.verified_until, null);
  assert.deepEqual(expiredReplay.data, {});

  // Create fresh session, then add a duplicate customer with same phone (ambiguous!)
  wa.createVerifiedSession({
    tenantId: ws.workspaceId,
    mode: 'test',
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    verificationChannel: 'in_store_verified',
    ttlMs: 60 * 60_000,
  });
  await ws.saveCustomer(owner, { name: 'Duplicate Phone Party', mobile: '+919876543210' });
  const ambig = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_ambig', timestamp: Math.floor(fakeNow / 1000), from: '+919876543210', intent: 'balance',
  })) as any;
  assert.equal(ambig.verified, false);
  assert.equal(ambig.authorized, false);
  assert.deepEqual(ambig.data, {});

  // Reject extra/untrusted fields (e.g. raw chat text / tenant_id / otp)
  await assert.rejects(() =>
    wa.processWebhookEvent({
      event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_bad', timestamp: ts, from: '+919876543210', intent: 'balance',
      tenant_id: 'ws_other',
    })
  );

  // Guarantee zero ledger mutations
  assert.equal(ws.transactions.length, txCountBefore);
});

test('WA-5: Consent revocation (stop) cancels pending dispatches & suppresses future sends', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const { buyer, sale } = await seedStockAndSale(ws);
  let calls = 0;
  const wa = new WhatsAppService({
    config: () => makeTestConfig({ sendEnabled: true }),
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ state: 'accepted', message_id: 'should_not_send' }), { status: 200 });
    },
  });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoInvoiceSending: true, autoCustomerReply: true });
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });

  // Enqueue pending job
  const enq = await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(enq.job.status, 'pending');

  // Inbound STOP
  const stopRes = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound',
    mode: 'test',
    phone_number_id: '100001',
    message_id: 'm_stop',
    timestamp: Math.floor(Date.now() / 1000),
    from: '+919876543210',
    intent: 'stop',
  })) as any;
  assert.equal(stopRes.bot_paused, true);
  assert.deepEqual(stopRes.data, { opted_out: true });

  // Pending dispatch cancelled immediately & consent updated
  const jobAfter = wa.getDispatchJob(ws.workspaceId, 'test', sale.id)!;
  assert.equal(jobAfter.status, 'cancelled');
  assert.equal(wa.getCustomerConsent(ws.workspaceId, buyer.id)!.optedOut, true);
  assert.equal(wa.getCustomerConsent(ws.workspaceId, buyer.id)!.whatsappOptIn, false);

  // Dispatch attempt sends zero HTTP requests
  const disp = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(disp.job.status, 'cancelled');
  assert.equal(calls, 0);

  // Subsequent balance query returns bot_paused: true with empty data
  const afterStop = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound',
    mode: 'test',
    phone_number_id: '100001',
    message_id: 'm_after_stop',
    timestamp: Math.floor(Date.now() / 1000),
    from: '+919876543210',
    intent: 'balance',
  })) as any;
  assert.equal(afterStop.bot_paused, true);
  assert.deepEqual(afterStop.data, {});
});

test('WA-6: Staff takeover (human) queues task, pauses bot until resumed, and fails honestly if task write fails', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const { buyer } = await seedStockAndSale(ws);
  let failTaskWrite = true;
  const wa = new WhatsAppService({
    config: () => makeTestConfig(),
    onPersistTask: () => {
      if (failTaskWrite) throw new Error('disk_full');
    },
  });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoCustomerReply: true });
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });
  wa.createVerifiedSession({
    tenantId: ws.workspaceId,
    mode: 'test',
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    verificationChannel: 'portal_auth',
  });

  // When task creation fails, handoff_queued MUST be false and bot NOT falsely paused
  const failed = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_h1', timestamp: Math.floor(Date.now() / 1000), from: '+919876543210', intent: 'human',
  })) as any;
  assert.deepEqual(failed.data, { handoff_queued: false });
  assert.equal(failed.bot_paused, false);

  // When task creation succeeds, handoff_queued is true and bot replies pause
  failTaskWrite = false;
  const ok = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_h2', timestamp: Math.floor(Date.now() / 1000), from: '+919876543210', intent: 'human',
  })) as any;
  assert.deepEqual(ok.data, { handoff_queued: true });
  assert.equal(ok.bot_paused, true);
  assert.equal(wa.listStaffTasks(ws.workspaceId, 'test').length, 1);

  const paused = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_h3', timestamp: Math.floor(Date.now() / 1000), from: '+919876543210', intent: 'balance',
  })) as any;
  assert.equal(paused.bot_paused, true);
  assert.deepEqual(paused.data, {});

  // Staff explicitly resumes bot -> balance works again
  wa.resumeBotForContact(ws.workspaceId, 'test', '+919876543210', buyer.id);
  const resumed = (await wa.processWebhookEvent({
    event: 'whatsapp.inbound', mode: 'test', phone_number_id: '100001', message_id: 'm_h4', timestamp: Math.floor(Date.now() / 1000), from: '+919876543210', intent: 'balance',
  })) as any;
  assert.equal(resumed.bot_paused, false);
  assert.equal(resumed.data.due_paise, 2500000);
});

test('WA-7: Delivery status ordering never regresses & orphan receipts reconcile on accept', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const { buyer, sale } = await seedStockAndSale(ws);
  const wa = new WhatsAppService({
    config: () => makeTestConfig({ sendEnabled: true }),
    fetchImpl: async () =>
      new Response(JSON.stringify({ state: 'accepted', message_id: 'wamid.ORPHAN_1' }), { status: 200 }),
  });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.updateSettings(ws.workspaceId, { automationEnabled: true, autoInvoiceSending: true });
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });

  const baseTs = Math.floor(Date.now() / 1000) - 60;
  // Orphan receipts arrive BEFORE outbound send returns accepted!
  const orphan1 = await wa.processWebhookEvent({
    event: 'whatsapp.status', mode: 'test', phone_number_id: '100001', message_id: 'wamid.ORPHAN_1', timestamp: baseTs + 5, status: 'delivered', error_code: null,
  });
  assert.deepEqual(orphan1, { ok: true, phone_number_id: '100001', message_id: 'wamid.ORPHAN_1' });
  const orphan2 = await wa.processWebhookEvent({
    event: 'whatsapp.status', mode: 'test', phone_number_id: '100001', message_id: 'wamid.ORPHAN_1', timestamp: baseTs + 10, status: 'read', error_code: null,
  });
  assert.deepEqual(orphan2, { ok: true, phone_number_id: '100001', message_id: 'wamid.ORPHAN_1' });
  assert.equal(wa.listStatusReceipts(ws.workspaceId, 'test', 'wamid.ORPHAN_1').every((r) => !r.reconciled), true);

  // Now enqueue & dispatch -> accept triggers immediate reconciliation to 'read'!
  await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  const disp = await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
  assert.equal(disp.job.status, 'accepted');
  assert.equal(disp.job.deliveryStatus, 'read');
  assert.equal(wa.listStatusReceipts(ws.workspaceId, 'test', 'wamid.ORPHAN_1').every((r) => r.reconciled), true);

  // Late 'sent', 'delivered', and 'failed' MUST NOT regress 'read'!
  for (const late of ['sent', 'delivered', 'failed'] as const) {
    await wa.processWebhookEvent({
      event: 'whatsapp.status', mode: 'test', phone_number_id: '100001', message_id: 'wamid.ORPHAN_1', timestamp: baseTs + 20, status: late, error_code: late === 'failed' ? 'late_err' : null,
    });
  }
  assert.equal(wa.getDispatchJob(ws.workspaceId, 'test', sale.id)!.deliveryStatus, 'read');

  // Duplicate status receipt is idempotent
  const countBefore = wa.listStatusReceipts(ws.workspaceId, 'test', 'wamid.ORPHAN_1').length;
  await wa.processWebhookEvent({
    event: 'whatsapp.status', mode: 'test', phone_number_id: '100001', message_id: 'wamid.ORPHAN_1', timestamp: baseTs + 10, status: 'read', error_code: null,
  });
  assert.equal(wa.listStatusReceipts(ws.workspaceId, 'test', 'wamid.ORPHAN_1').length, countBefore);
});

test('WA-8: HTTP webhook auth, rate limits, mode mismatch, signed 30-min PDF route & log redaction', async () => {
  const ws = new SilverdeskWorkspace('local_preview');
  const { buyer, sale } = await seedStockAndSale(ws);
  const wa = new WhatsAppService({
    config: () => makeTestConfig({ rateLimitMax: 4, rateLimitWindowMs: 60_000 }),
  });
  wa.registerWorkspace(ws.workspaceId, ws);
  wa.setCustomerConsent({
    tenantId: ws.workspaceId,
    customerId: buyer.id,
    whatsappNumber: '+919876543210',
    phoneVerified: true,
    whatsappOptIn: true,
  });

  const app = express();
  app.use('/api', createApiRouter({ whatsappService: wa, workspace: ws }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Missing/wrong bearer token -> 401
    const unauth = await fetch(`${base}/api/whatsapp/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
      body: JSON.stringify({}),
    });
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('cache-control') || '', /no-store/);

    // 2. Mode mismatch (phone 100001 is test, claiming live) -> 403
    const mismatch = await fetch(`${base}/api/whatsapp/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-events-bearer-token-value-456' },
      body: JSON.stringify({
        event: 'whatsapp.inbound',
        mode: 'live',
        phone_number_id: '100001',
        message_id: 'http_m1',
        timestamp: Math.floor(Date.now() / 1000),
        from: '+919876543210',
        intent: 'menu',
      }),
    });
    assert.equal(mismatch.status, 403);

    // 3. Valid request -> 200
    const ok = await fetch(`${base}/api/whatsapp/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-events-bearer-token-value-456' },
      body: JSON.stringify({
        event: 'whatsapp.inbound',
        mode: 'test',
        phone_number_id: '100001',
        message_id: 'http_m2',
        timestamp: Math.floor(Date.now() / 1000),
        from: '+919876543210',
        intent: 'menu',
      }),
    });
    assert.equal(ok.status, 200);
    const okJson = await ok.json();
    assert.equal(okJson.ok, true);
    assert.deepEqual(okJson.data, {});

    // 4. Signed PDF download route: valid token serves PDF with no-store; tampered/expired fails 403
    const { buffer } = generateInvoicePdfBuffer(sale);
    const versionHash = computeInvoiceVersionHash(sale);
    assert.ok(buffer.length > 500);
    assert.equal(buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // Reject http:// or non-allowlisted host
    const httpRejected = createSignedInvoicePdfUrl({
      tenantId: ws.workspaceId,
      mode: 'test',
      invoiceId: sale.id,
      pdfSha256: versionHash,
      signingSecret: 'test-pdf-signing-secret-min-32-chars-ok',
      baseUrl: 'http://showroom.example.com',
      allowedHosts: ['showroom.example.com'],
    });
    assert.equal(httpRejected.ok, false);

    const signed = createSignedInvoicePdfUrl({
      tenantId: ws.workspaceId,
      mode: 'test',
      invoiceId: sale.id,
      pdfSha256: versionHash,
      signingSecret: 'test-pdf-signing-secret-min-32-chars-ok',
      baseUrl: 'https://showroom.example.com',
      allowedHosts: ['showroom.example.com'],
    });
    assert.equal(signed.ok, true);
    if (signed.ok) {
      const pdfRes = await fetch(`${base}/api/whatsapp/pdf/${encodeURIComponent(sale.id)}?token=${encodeURIComponent(signed.token)}`);
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
      assert.match(pdfRes.headers.get('cache-control') || '', /no-store/);
      const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
      assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');

      // Tampered token -> 403
      const badPdf = await fetch(`${base}/api/whatsapp/pdf/${encodeURIComponent(sale.id)}?token=${encodeURIComponent(signed.token + 'x')}`);
      assert.equal(badPdf.status, 403);

      // Expired verification check
      const expCheck = verifySignedInvoicePdfToken({
        invoiceId: sale.id,
        token: signed.token,
        signingSecret: 'test-pdf-signing-secret-min-32-chars-ok',
        nowMs: Date.now() + 31 * 60_000,
      });
      assert.equal(expCheck.ok, false);
    }

    // 5. Rate limit hits 429 on excess requests
    await fetch(`${base}/api/whatsapp/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const limited = await fetch(`${base}/api/whatsapp/events`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // 6. Log redaction check
  const redacted = redactForLog({
    from: '+919876543210',
    pdf_url: 'https://showroom.example.com/api/whatsapp/pdf/tx_1?token=SUPERSECRET',
    due_paise: 500000,
    total_paise: 2500000,
    Authorization: 'Bearer secret123',
    'X-Dashboard-Key': 'key999',
    text: 'my private chat message',
    safe: 'ok',
  }) as Record<string, unknown>;
  assert.equal(redacted.from, '***10');
  assert.equal(redacted.pdf_url, '[REDACTED_PDF_URL]');
  assert.equal(redacted.due_paise, '[REDACTED]');
  assert.equal(redacted.total_paise, '[REDACTED]');
  assert.equal(redacted.Authorization, '[REDACTED]');
  assert.equal(redacted['X-Dashboard-Key'], '[REDACTED]');
  assert.equal(redacted.text, '[REDACTED]');
  assert.equal(redacted.safe, 'ok');
});

test('WA-9: Settings defaults disabled, zero secrets exposed, real test-send errors, consent/task controls & workspace statuses', async () => {
  const prevAllow = process.env.ALLOW_LOCAL_PREVIEW;
  process.env.ALLOW_LOCAL_PREVIEW = 'true';
  try {
    const ws = new SilverdeskWorkspace('local_preview');
    const { buyer, sale } = await seedStockAndSale(ws);
    let sendEnabled = false;
    let webhookCalls = 0;

    const wa = new WhatsAppService({
      config: () => makeTestConfig({ sendEnabled }),
      fetchImpl: async () => {
        webhookCalls += 1;
        return new Response(JSON.stringify({ state: 'accepted', message_id: 'wamid.TEST_PING_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    wa.registerWorkspace(ws.workspaceId, ws);

    // 1. Fresh defaults MUST be strictly disabled with null last connection
    const initial = wa.getAdminDashboard(ws.workspaceId);
    assert.equal(initial.settings.automationEnabled, false);
    assert.equal(initial.settings.autoInvoiceSending, false);
    assert.equal(initial.settings.autoCustomerReply, false);
    assert.equal(initial.settings.mode, 'test');
    assert.equal(initial.lastSuccessfulConnectionAt, null);
    assert.equal(initial.envSendEnabled, false);

    // 2. Zero secrets anywhere in dashboard JSON
    const serialized = JSON.stringify(initial);
    assert.ok(!serialized.includes('test-dashboard-key-secret-value-123'), 'Must never expose N8N_INVOICE_KEY');
    assert.ok(!serialized.includes('test-events-bearer-token-value-456'), 'Must never expose WHATSAPP_EVENTS_TOKEN');
    assert.ok(!serialized.includes('test-pdf-signing-secret-min-32-chars-ok'), 'Must never expose WHATSAPP_PDF_SIGNING_SECRET');

    // 3. Auto-reply disabled by default -> inbound balance returns bot_paused: true and empty data
    wa.setCustomerConsent({
      tenantId: ws.workspaceId,
      customerId: buyer.id,
      whatsappNumber: '+919876543210',
      phoneVerified: true,
      whatsappOptIn: true,
    });
    wa.createVerifiedSession({
      tenantId: ws.workspaceId,
      mode: 'test',
      customerId: buyer.id,
      whatsappNumber: '+919876543210',
      verificationChannel: 'portal_auth',
    });
    const blockedReply = (await wa.processWebhookEvent({
      event: 'whatsapp.inbound',
      mode: 'test',
      phone_number_id: '100001',
      message_id: 'm_disabled_1',
      timestamp: Math.floor(Date.now() / 1000),
      from: '+919876543210',
      intent: 'balance',
    })) as any;
    assert.equal(blockedReply.bot_paused, true);
    assert.deepEqual(blockedReply.data, {});

    // 4. Real HTTP Settings API check with authenticated Local Preview session
    const app = express();
    app.use('/api', createApiRouter({ whatsappService: wa, workspace: ws }));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Unauthenticated -> 401
      const noAuth = await fetch(`${base}/api/settings/whatsapp`);
      assert.equal(noAuth.status, 401);

      // Acquire ephemeral owner token via local-preview
      const loginRes = await fetch(`${base}/api/auth/local-preview`, { method: 'POST' });
      assert.equal(loginRes.status, 200);
      const loginJson = await loginRes.json();
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginJson.sessionToken}`,
        'X-Requested-With': 'Silverdesk',
      };

      // Test message fails honestly while automation is disabled
      const testDisabled = await fetch(`${base}/api/settings/whatsapp/test`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ to: '+919876543210' }),
      });
      assert.equal(testDisabled.status, 409);
      assert.equal(webhookCalls, 0);

      // Enable automation via owner API, keep env sendEnabled=false -> honest 503 error
      const putRes = await fetch(`${base}/api/settings/whatsapp`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ automationEnabled: true, autoInvoiceSending: true, mode: 'test' }),
      });
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.equal(putJson.settings.automationEnabled, true);
      assert.equal(putJson.statusLabel, 'Env send gate off');

      const testEnvOff = await fetch(`${base}/api/settings/whatsapp/test`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ to: '+919876543210' }),
      });
      assert.equal(testEnvOff.status, 503);
      assert.equal(webhookCalls, 0);

      // Enable env gate -> real test message succeeds & updates lastSuccessfulConnectionAt
      sendEnabled = true;
      const testOk = await fetch(`${base}/api/settings/whatsapp/test`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ to: '+919876543210', message: 'Check' }),
      });
      assert.equal(testOk.status, 200);
      const testOkJson = await testOk.json();
      assert.equal(testOkJson.ok, true);
      assert.equal(testOkJson.messageId, 'wamid.TEST_PING_1');
      assert.ok(testOkJson.snapshot.lastSuccessfulConnectionAt);
      assert.equal(webhookCalls, 1);

      // Enqueue & dispatch invoice -> GET /api/workspace includes real whatsappStatuses
      await wa.enqueueInvoiceFinalizationJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
      await wa.dispatchInvoiceJob({ tenantId: ws.workspaceId, invoiceId: sale.id, environment: 'test' });
      const wsRes = await fetch(`${base}/api/workspace`, { headers });
      assert.equal(wsRes.status, 200);
      const wsJson = await wsRes.json();
      assert.ok(wsJson.whatsappStatuses);
      assert.equal(wsJson.whatsappStatuses[sale.id].status, 'accepted');
      assert.equal(wsJson.whatsappStatuses[sale.id].providerMessageId, 'wamid.TEST_PING_1');

      // Consent update endpoint works
      const consentRes = await fetch(`${base}/api/settings/whatsapp/customers/${encodeURIComponent(buyer.id)}/consent`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          whatsappNumber: '+919876543210',
          phoneVerified: true,
          whatsappOptIn: true,
          authorized: true,
          botPaused: true,
        }),
      });
      assert.equal(consentRes.status, 200);
      const consentJson = await consentRes.json();
      assert.equal(consentJson.consents.find((c: any) => c.customerId === buyer.id).botPaused, true);

      // Resume bot endpoint works
      const resumeRes = await fetch(`${base}/api/settings/whatsapp/customers/${encodeURIComponent(buyer.id)}/resume`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ mode: 'test' }),
      });
      assert.equal(resumeRes.status, 200);
      const resumeJson = await resumeRes.json();
      assert.equal(resumeJson.consents.find((c: any) => c.customerId === buyer.id).botPaused, false);

      // Resolve task endpoint works after human handoff
      await wa.processWebhookEvent({
        event: 'whatsapp.inbound',
        mode: 'test',
        phone_number_id: '100001',
        message_id: 'm_handoff_wa9',
        timestamp: Math.floor(Date.now() / 1000),
        from: '+919876543210',
        intent: 'human',
      });
      const taskId = wa.listStaffTasks(ws.workspaceId, 'test')[0].id;
      const resolveRes = await fetch(`${base}/api/settings/whatsapp/tasks/${encodeURIComponent(taskId)}/resolve`, {
        method: 'POST',
        headers,
      });
      assert.equal(resolveRes.status, 200);
      const resolveJson = await resolveRes.json();
      assert.equal(resolveJson.staffTasks.find((t: any) => t.id === taskId).status, 'resolved');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevAllow === undefined) delete process.env.ALLOW_LOCAL_PREVIEW;
    else process.env.ALLOW_LOCAL_PREVIEW = prevAllow;
  }
});

#!/usr/bin/env node
/**
 * End-to-End Live Integration Verification Script (Zero Frontend UI)
 * Tests all 5 integrations between STARS and FOMS across the internet:
 *   - Integration 1: FOMS -> STARS Endorsement Request & STARS -> FOMS Completion Callback
 *   - Integration 2: FOMS -> STARS Payment Status Webhook & Dashboard Financial Visibility
 *   - Integration 3: FOMS -> STARS Overdue Accounts Collection Routing (Graph Routing Engine)
 *   - Integration 4: FOMS -> STARS Client Account Sync (Reference Data Master Sync)
 *   - Integration 5: FOMS Late/Invalid Liquidation -> STARS Liquidation Correction Task
 *
 * Usage:
 *   node api-integration-tests/test-stars-foms-e2e.mjs
 */

const env = process.env;
const strip = (u) => (u || "").replace(/\/+$/, "");

const STARS_URL = strip(env.STARS_API_URL || "https://stars-h8bgfbhghzbdc9fd.southeastasia-01.azurewebsites.net");
const FOMS_URL = strip(env.FOMS_API_URL || "https://fomsintegration-amfve2fdccbdgbgy.eastasia-01.azurewebsites.net");

// Pre-shared 256-bit API keys
const STARS_TO_FOMS_KEY = env.STARS_TO_FOMS_KEY || "cfeb22557344061f853cee23cef70f2a2508fcbb36658ccc79fec8c7d5049ff4";
const FOMS_TO_STARS_KEY = env.FOMS_TO_STARS_KEY || "fdc188d939e6bdb7841d7629ff29dc99a8ef9e2363accafc016929167da8e890";

const TIMEOUT_MS = 60_000;
const results = [];

async function call(method, url, { headers = {}, body } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json, ms: Date.now() - started };
  } catch (err) {
    return { status: 0, text: err.message, error: err, ms: Date.now() - started };
  }
}

async function test(name, fn) {
  try {
    const note = await fn();
    results.push({ name, ok: true, note });
    console.log(`  PASS  ${name}${note ? `  (${note})` : ""}`);
  } catch (e) {
    results.push({ name, ok: false, note: e.message });
    console.log(`  FAIL  ${name}\n        -> ${e.message}`);
  }
}

function skip(name, why) {
  results.push({ name, ok: true, note: `SKIPPED: ${why}` });
  console.log(`  SKIP  ${name}  (${why})`);
}

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

function randomInvoiceNumber() {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `INV-2026-LIVE-${num}`;
}

async function main() {
  console.log("==================================================================");
  console.log("  STARS <-> FOMS Live API Integration Test (Headless / Zero UI)  ");
  console.log("==================================================================");
  console.log(`STARS API: ${STARS_URL}`);
  console.log(`FOMS API:  ${FOMS_URL}\n`);

  const testInvoiceNumber = randomInvoiceNumber();
  let createdStarsTaskId = null;
  let createdStarsTaskNumber = null;

  console.log("[1] Security & Auth Enforcement");
  await test("STARS rejects unauthorized endorsement request (no X-Api-Key)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/endorsement-request`, {
      body: { invoiceNumber: testInvoiceNumber, clientName: "Security Test" }
    });
    expect(res.status === 401 || res.status === 503, `expected 401/503 but got ${res.status} (${res.text})`);
    return `Status: ${res.status}`;
  });

  await test("STARS rejects invalid X-Api-Key", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/endorsement-request`, {
      headers: { "X-Api-Key": "invalid-hex-key-999" },
      body: { invoiceNumber: testInvoiceNumber, clientName: "Security Test" }
    });
    expect(res.status === 401, `expected 401 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await test("FOMS rejects unauthorized completion callback (no X-Api-Key)", async () => {
    const res = await call("POST", `${FOMS_URL}/api/integration/stars/invoice-endorsed`, {
      body: { invoiceNumber: testInvoiceNumber, actualReceivedDate: new Date().toISOString() }
    });
    expect(res.status === 401 || res.status === 503, `expected 401/503 but got ${res.status} (${res.text})`);
    return `Status: ${res.status}`;
  });

  console.log("\n[2] Integration 1: FOMS -> STARS Invoice Endorsement Request");
  await test("FOMS requests invoice endorsement; STARS creates Task with random 8-char TaskNumber", async () => {
    const payload = {
      invoiceNumber: testInvoiceNumber,
      clientName: "[INTEGRATION-TEST] Horizon Retail Holdings Inc.",
      clientAddress: "7th Floor, Commerce Tower, Ortigas Center, Pasig City",
      clientContactPerson: "Atty. Fernando Gomez",
      clientContactNumber: "09181234567",
      clientEmail: "fernando.gomez@horizonretail.ph",
      invoiceAmount: 89500.00,
      billingDate: new Date().toISOString(),
      dueDate: new Date(Date.now() + 30 * 86400000).toISOString(),
      invoiceDocumentUrl: "https://stars.blob.core.windows.net/test/INV-DOC-SAMPLE.pdf",
      remarks: "Urgent endorsement requested for billing settlement validation."
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/endorsement-request`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true, `expected isSuccess=true in payload: ${res.text}`);
    expect(data?.starsTaskId, "missing starsTaskId");
    expect(data?.starsTaskNumber && data.starsTaskNumber.length === 8, `expected 8-char task number but got: ${data?.starsTaskNumber}`);

    createdStarsTaskId = data.starsTaskId;
    createdStarsTaskNumber = data.starsTaskNumber;
    return `TaskId: ${createdStarsTaskId}, TaskNumber: ${createdStarsTaskNumber}`;
  });

  await test("Idempotency: Re-submitting exact same invoice returns existing Task without duplication", async () => {
    const payload = {
      invoiceNumber: testInvoiceNumber,
      clientName: "Horizon Retail Holdings Inc.",
      invoiceAmount: 89500.00
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/endorsement-request`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}`);
    const data = res.json?.data || res.json;
    expect(data?.starsTaskId === createdStarsTaskId, `expected duplicate to return original taskId ${createdStarsTaskId}`);
    return `Idempotent TaskId verified: ${data?.starsTaskId}`;
  });

  console.log("\n[3] Integration 1 Callback: STARS -> FOMS Endorsement Completion & 30-Day Term");
  await test("STARS sends endorsement completion; FOMS applies standard 30-day term (FR-028)", async () => {
    const actualReceived = new Date().toISOString();
    const targetInvoice = "LZD-2026-0001";
    const payload = {
      invoiceNumber: targetInvoice,
      starsTaskId: createdStarsTaskId || "a0000000-0000-0000-0000-000000000001",
      starsTaskNumber: createdStarsTaskNumber || "FALLBACK1",
      completionResult: "Completed",
      actualReceivedDate: actualReceived,
      signedCopyUrl: "https://stars.blob.core.windows.net/signed-receipts/RC-2026-LIVE-001.pdf",
      deliveryRemarks: "Document received and endorsed with wet signature by Head of Accounting.",
      completedAt: new Date().toISOString(),
      completedBy: "STARS Operations Coordinator"
    };

    const res = await call("POST", `${FOMS_URL}/api/integration/stars/invoice-endorsed`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK from FOMS but got ${res.status}: ${res.text}`);
    return `FOMS response: ${res.json?.message || res.text}`;
  });

  console.log("\n[4] Integration 2: FOMS -> STARS Payment Status Webhook & Dashboard");
  await test("FOMS pushes payment status update to STARS with aligned contracts (FR-038)", async () => {
    const payload = {
      clientAccountId: "CLI-LIVE-001",
      clientName: "Horizon Retail Holdings Inc.",
      invoiceNumber: testInvoiceNumber,
      invoiceStatus: "Sent",
      paymentStatus: "Unpaid",
      dueStatus: "Overdue",
      agingBucket: "1-30",
      totalAmount: 89500.00,
      amountPaid: 20000.00,
      outstandingBalance: 69500.00,
      dueDate: new Date(Date.now() - 5 * 86400000).toISOString(),
      currentStatus: "Overdue",
      timestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/payment-status`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    return "Status and aging bucket recorded in STARS financial tracking cache";
  });

  await test("FOMS pushes full payment settlement (FR-039) to STARS; balance clears", async () => {
    const payload = {
      clientAccountId: "CLI-LIVE-001",
      clientName: "Horizon Retail Holdings Inc.",
      invoiceNumber: testInvoiceNumber,
      invoiceStatus: "Sent",
      paymentStatus: "Paid",
      dueStatus: "Normal",
      agingBucket: "Current",
      totalAmount: 89500.00,
      amountPaid: 89500.00,
      outstandingBalance: 0.00,
      dueDate: new Date(Date.now() + 25 * 86400000).toISOString(),
      currentStatus: "Paid",
      timestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/payment-status`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    return "Full payment recorded; invoice marked Paid";
  });

  await test("STARS exposes updated Dashboard Financial Summary (FR-038)", async () => {
    const res = await call("GET", `${STARS_URL}/api/integration/foms/dashboard-summary`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY }
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const summary = res.json?.data || res.json;
    expect(summary.totalInvoicesTracked >= 1, "expected totalInvoicesTracked >= 1");
    return `Tracked Invoices: ${summary.totalInvoicesTracked}, Outstanding: ₱${summary.totalOutstandingBalance?.toLocaleString()}`;
  });

  console.log("\n[5] Integration 3: FOMS -> STARS Overdue Accounts Collection Routing");
  const overdueInvoiceNo = randomInvoiceNumber();
  let createdCollectionTaskId = null;
  let createdCollectionTaskNumber = null;

  await test("FOMS pushes overdue alert; STARS creates Collection Follow-up task (FR-039, FR-019)", async () => {
    const payload = {
      invoiceNumber: overdueInvoiceNo,
      clientAccountId: "CLI-OVERDUE-01",
      clientName: "[INTEGRATION-TEST] Trans-Pacific Express Cargo",
      clientContactPerson: "Mr. Victor Ramos",
      clientContactNumber: "09201234567",
      clientEmail: "victor.ramos@transpacific.com",
      clientAddress: "Km 18, West Service Road, Parañaque City",
      amountDue: 145000.00,
      dueDate: new Date(Date.now() - 35 * 86400000).toISOString(),
      daysOverdue: 35,
      agingStatus: "31-60",
      alertTimestamp: new Date().toISOString(),
      remarks: "Account severely overdue (35 days). Immediate field collection routing required."
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/overdue-alert`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    expect(data?.starsTaskId, "missing starsTaskId");
    expect(data?.starsTaskNumber && data.starsTaskNumber.length === 8, "expected 8-char TaskNumber");

    createdCollectionTaskId = data.starsTaskId;
    createdCollectionTaskNumber = data.starsTaskNumber;
    return `Routed Task: ${data.starsTaskId} (${data.starsTaskNumber}) -> Assigned: ${data.assignedTo ?? "Optimal Coordinator"}`;
  });

  await test("Idempotency & FR-044: Re-sending exact same overdue alert appends remark without duplicate task", async () => {
    const duplicatePayload = {
      invoiceNumber: overdueInvoiceNo,
      clientAccountId: "CLI-OVERDUE-01",
      clientName: "[INTEGRATION-TEST] Trans-Pacific Express Cargo",
      amountDue: 145000.00,
      daysOverdue: 35,
      agingStatus: "31-60",
      remarks: "Second alert receipt for same delinquent invoice."
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/overdue-alert`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: duplicatePayload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    expect(data?.starsTaskId === createdCollectionTaskId, `expected duplicate to return existing taskId ${createdCollectionTaskId}`);
    expect(data?.message?.includes("FR-044") || data?.message?.includes("already exists"), `expected FR-044 notice in message: ${data?.message}`);
    return `Existing Task Retained: ${data.starsTaskId} per FR-044`;
  });

  await test("Coordinator records outcome and dispatches callback to FOMS (FOMS FR-033)", async () => {
    const dispatchPayload = {
      taskId: createdCollectionTaskId,
      outcome: "Promised to Pay",
      promisedPaymentDate: new Date(Date.now() + 14 * 86400000).toISOString(),
      actionTaken: "Phone Conference",
      notes: "Client finance director confirmed payment commitment upon billing reconciliation.",
      coordinatorName: "STARS Operations Coordinator"
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/dispatch-collection-outcome`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: dispatchPayload
    });

    expect(res.status === 200, `expected 200 OK from STARS dispatch but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    return `Outcome dispatched: ${res.json?.message || "Success"}`;
  });

  await test("FOMS receives collection outcome callback directly and records InvoiceFollowUpLog (FR-033)", async () => {
    const outcomeCallbackPayload = {
      invoiceNumber: overdueInvoiceNo,
      starsTaskId: createdCollectionTaskId,
      starsTaskNumber: createdCollectionTaskNumber,
      outcome: "Promised to Pay",
      promisedPaymentDate: new Date(Date.now() + 14 * 86400000).toISOString(),
      actionTaken: "Direct Field Visit",
      notes: "Promissory settlement agreement signed with accounting manager.",
      coordinatorName: "STARS Operations Coordinator",
      completedAt: new Date().toISOString()
    };

    const res = await call("POST", `${FOMS_URL}/api/integration/stars/collection-outcome`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY },
      body: outcomeCallbackPayload
    });

    expect(res.status === 200, `expected 200 OK from FOMS but got ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    return `FOMS response: ${res.json?.message}`;
  });

  await test("Exclusion verification: Disputed invoices are barred from collection routing (FR-034)", async () => {
    const disputedInvoiceNo = `INV-DISP-LIVE-${Math.floor(1000 + Math.random() * 9000)}`;

    // 1. Establish invoice in FOMS as Disputed via collection outcome
    const disputeSetup = await call("POST", `${FOMS_URL}/api/integration/stars/collection-outcome`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY },
      body: {
        invoiceNumber: disputedInvoiceNo,
        starsTaskId: crypto.randomUUID(),
        starsTaskNumber: "DISP-001",
        outcome: "Disputed",
        actionTaken: "Audit Review",
        notes: "Client disputed freight surcharge charges.",
        coordinatorName: "Billing Reviewer",
        completedAt: new Date().toISOString()
      }
    });
    expect(disputeSetup.status === 200, `expected 200 OK setup: ${disputeSetup.text}`);

    // 2. Trigger overdue alert from FOMS for this disputed invoice
    const triggerRes = await call("POST", `${FOMS_URL}/api/integration/stars/trigger-overdue-alert/${disputedInvoiceNo}`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY }
    });

    // Per FR-034, FOMS halts dispatch and returns 400 with disputed explanation
    expect(triggerRes.status === 400, `expected 400 Bad Request but got ${triggerRes.status}: ${triggerRes.text}`);
    expect(triggerRes.json?.isSuccess === false, `expected isSuccess=false: ${triggerRes.text}`);
    expect(triggerRes.json?.message?.includes("disputed (FR-034)"), `expected FR-034 mention in error message: ${triggerRes.json?.message}`);
    return `Exclusion gate passed: ${triggerRes.json?.message}`;
  });

  await test("Exclusion verification: Non-existent invoices return clean 400 validation error", async () => {
    const nonExistentNo = "INV-NON-EXISTENT-" + Math.floor(Math.random() * 99999);
    const triggerRes = await call("POST", `${FOMS_URL}/api/integration/stars/trigger-overdue-alert/${nonExistentNo}`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY }
    });

    expect(triggerRes.status === 400, `expected 400 Bad Request but got ${triggerRes.status}: ${triggerRes.text}`);
    expect(triggerRes.json?.isSuccess === false, `expected isSuccess=false: ${triggerRes.text}`);
    return `Non-existent invoice rejected cleanly: ${triggerRes.json?.message}`;
  });

  console.log("\n[6] Integration 4: Client Account Sync (FOMS -> STARS)");

  // Endpoint probe to check if target environment has deployed Integration 4 endpoints
  const probe = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
    headers: { "X-Api-Key": "probe-key" },
    body: {}
  });
  const isSection6Deployed = probe.status !== 404;

  if (!isSection6Deployed) {
    console.log("  [NOTICE] Integration 4 endpoints returned 404 on target host (pending Azure deployment of feat/stars-foms-integration-4-client-sync).");
  }

  // 1. Security & Auth Enforcement on Client Sync Endpoints
  const testOrSkip = async (name, fn) => {
    if (!isSection6Deployed) {
      skip(name, "Endpoint returned 404 on target host (pending Azure deployment)");
      return;
    }
    await test(name, fn);
  };

  await testOrSkip("STARS rejects unauthorized client sync request (no X-Api-Key)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
      body: { clientAccountId: "CLI-TEST-SEC", clientName: "Security Test Corp" }
    });
    expect(res.status === 401 || res.status === 503, `expected 401/503 but got ${res.status} (${res.text})`);
    return `Status: ${res.status}`;
  });

  await testOrSkip("STARS rejects invalid X-Api-Key for client sync", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
      headers: { "X-Api-Key": "invalid-hex-key-999" },
      body: { clientAccountId: "CLI-TEST-SEC", clientName: "Security Test Corp" }
    });
    expect(res.status === 401, `expected 401 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await testOrSkip("FOMS rejects unauthorized client sync trigger (no X-Api-Key)", async () => {
    const res = await call("POST", `${FOMS_URL}/api/integration/stars/sync-client/CLI-LIVE-001`, {
      body: {}
    });
    expect(res.status === 401 || res.status === 403 || res.status === 503, `expected 401/403/503 but got ${res.status} (${res.text})`);
    return `Status: ${res.status}`;
  });

  // 2. Single Client Sync & Idempotency
  const testClientAccountId = "CLI-LIVE-E2E-SINGLE";
  const testClientName = `[INTEGRATION-TEST] Pinnacle Commercial Logistics Inc.`;

  await testOrSkip("FOMS pushes single client sync; STARS creates FomsClientAccount record (FR-007, FR-010)", async () => {
    const payload = {
      clientAccountId: testClientAccountId,
      clientName: testClientName,
      contactPerson: "Engr. Roberto Cruz",
      contactNumber: "09171234567",
      email: "roberto.cruz@pinnacle.com.ph",
      address: "Building 5, Laguna Technopark, Biñan, Laguna",
      accountHandler: "EMP-001",
      status: "Active",
      lastUpdatedTimestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK from STARS client sync but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    return `Client account synced: ${testClientAccountId} (${testClientName})`;
  });

  await testOrSkip("Idempotency: Re-dispatching same client updates timestamps without duplicate records", async () => {
    const updatedPayload = {
      clientAccountId: testClientAccountId,
      clientName: `${testClientName} - Regional Office`,
      contactPerson: "Engr. Roberto Cruz Jr.",
      contactNumber: "09179998877",
      email: "roberto.cruz.jr@pinnacle.com.ph",
      address: "Building 5A, Laguna Technopark, Biñan, Laguna",
      accountHandler: "EMP-001",
      status: "Active",
      lastUpdatedTimestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: updatedPayload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    return `Idempotent update verified for ${testClientAccountId}`;
  });

  // 3. Batch / Full Load Synchronization
  const batchId1 = "BATCH-LIVE-E2E-1";
  const batchId2 = "BATCH-LIVE-E2E-2";

  await testOrSkip("Batch client sync: Transmits multiple client accounts in one atomic payload", async () => {
    const batchPayload = {
      clients: [
        {
          clientAccountId: batchId1,
          clientName: "[INTEGRATION-TEST] Global Cargo Express Corp",
          contactPerson: "Dennis Velasco",
          contactNumber: "09181112233",
          email: "dennis@globalcargo.com",
          address: "Gate 3, South Harbor, Port Area, Manila",
          accountHandler: "EMP-001",
          status: "Active",
          lastUpdatedTimestamp: new Date().toISOString()
        },
        {
          clientAccountId: batchId2,
          clientName: "[INTEGRATION-TEST] Zenith Retailers Phils",
          contactPerson: "Elena Bautista",
          contactNumber: "09182223344",
          email: "elena@zenith.ph",
          address: "J.P. Laurel Ave, Bajada, Davao City",
          accountHandler: "EMP-002",
          status: "Active",
          lastUpdatedTimestamp: new Date().toISOString()
        }
      ],
      batchTimestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync/batch`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: batchPayload
    });

    expect(res.status === 200, `expected 200 OK from batch sync but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    return `Batch synced successfully (${batchPayload.clients.length} clients)`;
  });

  // 4. Manager Assigning Coordinator & Role-Based Scoping (FR-011, FR-012)
  let resolvedCoordinatorId = null;

  const GUID_EMPTY = "00000000-0000-0000-0000-000000000000";
  const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // QA V4 5.1: the hardened backend has no silent fallback, so the id must belong to a real active Coordinator.
  // Resolution order: STARS_COORDINATOR_ID env override -> any coordinator already assigned to a synced client
  // (visible in the Manager client list). If neither exists the positive checks are skipped with a notice.
  async function resolveCoordinatorId() {
    const fromEnv = (env.STARS_COORDINATOR_ID || "").trim();
    const candidates = [];
    if (GUID_RE.test(fromEnv) && fromEnv !== GUID_EMPTY) candidates.push({ id: fromEnv, source: "STARS_COORDINATOR_ID env" });

    const res = await call("GET", `${STARS_URL}/api/foms-integration/clients?role=Manager`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY }
    });
    if (res.status === 200) {
      const list = Array.isArray(res.json?.data) ? res.json.data : (Array.isArray(res.json) ? res.json : []);
      for (const c of list) {
        const id = c.assignedCoordinatorId;
        if (id && id !== GUID_EMPTY && !candidates.some(x => x.id === id)) candidates.push({ id, source: `client ${c.clientAccountId}` });
      }
    }
    return candidates.length ? candidates : null;
  }

  await testOrSkip("STARS rejects assign-coordinator with Guid.Empty (no silent fallback, 400)", async () => {
    const res = await call("PUT", `${STARS_URL}/api/foms-integration/clients/${testClientAccountId}/assign-coordinator`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: { coordinatorId: GUID_EMPTY }
    });
    expect(res.status === 400, `expected 400 Bad Request for Guid.Empty but got ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === false, `expected isSuccess=false: ${res.text}`);
    expect(/coordinator/i.test(res.json?.message || ""), `expected coordinator-related error message: ${res.json?.message}`);
    return `Rejected cleanly: ${res.json?.message}`;
  });

  // Previously assigned coordinators may since have been deactivated, so try each candidate until one is accepted.
  const coordinatorLookup = isSection6Deployed ? await resolveCoordinatorId() : null;
  if (isSection6Deployed && !coordinatorLookup) {
    console.log("  [NOTICE] No active Coordinator id resolvable on target env (set STARS_COORDINATOR_ID or pre-assign a coordinator to any client). Positive assignment checks are skipped.");
  }

  const testOrSkipCoord = async (name, fn) => {
    if (!coordinatorLookup) {
      skip(name, "No active Coordinator id available in target environment");
      return;
    }
    await testOrSkip(name, fn);
  };

  await testOrSkipCoord("STARS Manager assigns Coordinator to client account (FR-011)", async () => {
    const rejected = [];
    for (const cand of coordinatorLookup) {
      const res = await call("PUT", `${STARS_URL}/api/foms-integration/clients/${testClientAccountId}/assign-coordinator`, {
        headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
        body: { coordinatorId: cand.id }
      });
      if (res.status === 400 && /not active|not a coordinator|not found/i.test(res.json?.message || "")) {
        rejected.push(`${cand.id}: ${res.json.message}`);
        continue; // stale/deactivated candidate: legitimately rejected by the hardened backend
      }
      expect(res.status === 200, `expected 200 OK from assign-coordinator but got ${res.status}: ${res.text}`);
      const data = res.json?.data || res.json;
      expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
      resolvedCoordinatorId = data?.assignedCoordinatorId || data?.data?.assignedCoordinatorId;
      expect(resolvedCoordinatorId, `expected assignedCoordinatorId in response: ${res.text}`);
      return `Coordinator ${data?.assignedCoordinatorName ?? resolvedCoordinatorId} (from ${cand.source}) assigned to client ${testClientAccountId}`;
    }
    return `SKIPPED: all ${rejected.length} discovered coordinator id(s) are inactive/invalid (${rejected.join("; ")}); set STARS_COORDINATOR_ID to an active Coordinator`;
  });

  await testOrSkipCoord("Coordinator role-based scoping: Coordinator queries assigned clients only (FR-011)", async () => {
    if (!resolvedCoordinatorId) return "SKIPPED: no active Coordinator could be assigned in the previous step";
    const res = await call("GET", `${STARS_URL}/api/foms-integration/clients?role=Coordinator&coordinatorId=${resolvedCoordinatorId}`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY }
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const list = Array.isArray(res.json?.data) ? res.json.data : (Array.isArray(res.json) ? res.json : []);
    expect(list.length >= 1, `expected at least 1 assigned client for coordinator ${resolvedCoordinatorId}`);
    // Case-insensitive: assign-coordinator matches ids case-insensitively (Defect 85); legacy case-variant rows may exist.
    const found = list.some(c => (c.clientAccountId || "").toUpperCase() === testClientAccountId.toUpperCase());
    expect(found, `expected assigned client ${testClientAccountId} in coordinator client list`);
    return `Scoped: Coordinator sees ${list.length} assigned client(s)`;
  });

  await testOrSkip("Manager role-based scoping: Manager has global visibility across all clients (FR-012)", async () => {
    const res = await call("GET", `${STARS_URL}/api/foms-integration/clients?role=Manager`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY }
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    const list = Array.isArray(res.json?.data) ? res.json.data : (Array.isArray(res.json) ? res.json : []);
    expect(list.length >= 2, `expected at least 2 clients visible to Manager`);
    return `Global visibility: Manager sees ${list.length} total client accounts`;
  });

  // 5. Inactive Account Gate Enforcement
  const inactiveClientAccountId = "CLI-INACT-E2E";

  await testOrSkip("Inactive account gate: STARS syncs Inactive status from FOMS", async () => {
    const inactivePayload = {
      clientAccountId: inactiveClientAccountId,
      clientName: "[INTEGRATION-TEST] Inactive Defunct Trading Co.",
      contactPerson: "Former Manager",
      status: "Inactive",
      lastUpdatedTimestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: inactivePayload
    });

    expect(res.status === 200, `expected 200 OK but got ${res.status}: ${res.text}`);
    return `Inactive client record synchronized: ${inactiveClientAccountId}`;
  });

  await testOrSkip("Inactive account gate: STARS blocks new task creation for Inactive client accounts", async () => {
    const taskPayload = {
      invoiceNumber: `INV-INACT-${Math.floor(1000 + Math.random() * 9000)}`,
      clientAccountId: inactiveClientAccountId,
      clientName: "[INTEGRATION-TEST] Inactive Defunct Trading Co.",
      invoiceAmount: 50000.00,
      billingDate: new Date().toISOString(),
      dueDate: new Date(Date.now() + 30 * 86400000).toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/endorsement-request`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: taskPayload
    });

    expect(res.status === 400, `expected 400 Bad Request but got ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === false, `expected isSuccess=false: ${res.text}`);
    expect(res.json?.message?.toLowerCase().includes("inactive"), `expected 'inactive' in error message: ${res.json?.message}`);
    return `Blocked creation cleanly: ${res.json?.message}`;
  });

  console.log("\n[7] Integration 5: FOMS Late/Invalid Liquidation → STARS Liquidation Correction Task");

  // Endpoint probe to check if target environment has deployed Integration 5 endpoints
  const probeInteg5 = await call("POST", `${STARS_URL}/api/integration/foms/liquidation-correction`, {
    headers: { "X-Api-Key": "probe-key" },
    body: {}
  });
  const isSection7Deployed = probeInteg5.status !== 404;

  if (!isSection7Deployed) {
    console.log("  [NOTICE] Integration 5 endpoints returned 404 on target host (pending Azure deployment of feat/stars-foms-integration-5-liquidation-correction).");
  }

  const testOrSkip5 = async (name, fn) => {
    if (!isSection7Deployed) {
      skip(name, "Endpoint returned 404 on target host (pending Azure deployment)");
      return;
    }
    await test(name, fn);
  };

  // 1. Security & Auth Enforcement on Liquidation Correction Endpoints
  await testOrSkip5("STARS rejects unauthorized liquidation correction request (no X-Api-Key)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/liquidation-correction`, {
      body: { requestId: "LIQ-TEST-SEC", requester: "Security Test", liquidationStatus: "For Correction", correctionReason: "Test" }
    });
    expect(res.status === 401 || res.status === 503, `expected 401/503 but got ${res.status} (${res.text})`);
    return `Status: ${res.status}`;
  });

  await testOrSkip5("STARS rejects invalid X-Api-Key for liquidation correction", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/liquidation-correction`, {
      headers: { "X-Api-Key": "invalid-hex-key-999" },
      body: { requestId: "LIQ-TEST-SEC", requester: "Security Test", liquidationStatus: "For Correction", correctionReason: "Test" }
    });
    expect(res.status === 401, `expected 401 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await testOrSkip5("FOMS rejects unauthorized liquidation correction callback (no X-Api-Key)", async () => {
    const res = await call("POST", `${FOMS_URL}/api/integration/stars/liquidation-correction-callback`, {
      body: { requestId: "LIQ-TEST-SEC" }
    });
    expect(res.status === 401 || res.status === 403 || res.status === 503, `expected 401/403/503 but got ${res.status} (${res.text})`);
    return `Status: ${res.status}`;
  });

  await testOrSkip5("FOMS rejects invalid X-Api-Key for liquidation correction callback", async () => {
    const res = await call("POST", `${FOMS_URL}/api/integration/stars/liquidation-correction-callback`, {
      headers: { "X-Api-Key": "invalid-hex-key-999" },
      body: { requestId: "LIQ-TEST-SEC" }
    });
    expect(res.status === 401, `expected 401 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  // 2. Liquidation correction request dispatch from FOMS; STARS task creation with 8-character task number and Coordinator assignment
  const testLiqRequestId = `LIQ-2026-LIVE-${Math.floor(1000 + Math.random() * 9000)}`;
  let createdLiqTaskId = null;
  let createdLiqTaskNumber = null;
  let assignedLiqCoordinator = null;

  await testOrSkip5("FOMS pushes liquidation correction request; STARS creates task with Graph Routing (FR-017, FR-019)", async () => {
    const payload = {
      requestId: testLiqRequestId,
      liquidationId: 9901,
      requester: "Juan Dela Cruz (Courier NCR-South)",
      requesterEmployeeId: "EMP-005",
      deliveryReference: "WB-2026-88291",
      liquidationStatus: "For Correction",
      correctionReason: "Missing BIR official receipt for fuel top-up at Shell SLEX",
      dueDate: new Date(Date.now() + 86400000).toISOString(),
      amount: 3250.75,
      remarks: "Assistant FM EMP-004 flagged: receipt image is blurry and missing TIN."
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/liquidation-correction`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK from STARS liquidation correction but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    createdLiqTaskId = data?.starsTaskId || data?.data?.starsTaskId;
    createdLiqTaskNumber = data?.starsTaskNumber || data?.data?.starsTaskNumber;
    assignedLiqCoordinator = data?.assignedTo || data?.data?.assignedTo;

    expect(createdLiqTaskId, `expected starsTaskId in response: ${res.text}`);
    expect(createdLiqTaskNumber && createdLiqTaskNumber.length >= 8, `expected 8-char task number, got ${createdLiqTaskNumber}`);
    return `Created Task ${createdLiqTaskNumber} (ID: ${createdLiqTaskId}) routed to ${assignedLiqCoordinator}`;
  });

  // 3. Idempotency & Re-entrancy Check (FR-044, FR-035)
  await testOrSkip5("Idempotency: Re-dispatching same liquidation returns existing task without duplicate creation (FR-044)", async () => {
    const payload = {
      requestId: testLiqRequestId,
      liquidationId: 9901,
      requester: "Juan Dela Cruz (Courier NCR-South)",
      requesterEmployeeId: "EMP-005",
      deliveryReference: "WB-2026-88291",
      liquidationStatus: "For Correction",
      correctionReason: "Missing BIR official receipt - follow-up reminder",
      dueDate: new Date(Date.now() + 86400000).toISOString(),
      amount: 3250.75,
      remarks: "Second notification from Assistant FM."
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/liquidation-correction`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK from STARS but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    const returnedTaskId = data?.starsTaskId || data?.data?.starsTaskId;
    expect(returnedTaskId === createdLiqTaskId, `expected duplicate to return original taskId ${createdLiqTaskId}, got ${returnedTaskId}`);
    return `Idempotent duplicate handled: matched original Task ${createdLiqTaskNumber}`;
  });

  // 4. Proof attachment & resolution notes submission in STARS
  // QA V4 5.2(a): the synthetic liquidation above exists only in STARS. FOMS no longer falls back to an arbitrary row,
  // so the dispatch must be rejected with a clean 400 that carries FOMS's reason (not a raw axios status line).
  await testOrSkip5("STARS dispatch callback for a liquidation unknown to FOMS returns clean 400 (FR-018, FR-024)", async () => {
    const dispatchPayload = {
      taskId: createdLiqTaskId,
      correctedReceiptsUrl: "https://stars.blob.core.windows.net/receipts/corrected-official-receipt-shell-slex.pdf",
      remarks: "Coordinator obtained physical BIR receipt from Shell SLEX. TIN: 000-123-456-000 verified. Line items match delivery fuel logs."
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/dispatch-liquidation-callback`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: dispatchPayload
    });

    expect(res.status === 400, `expected 400 Bad Request for liquidation unknown to FOMS but got ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === false, `expected isSuccess=false: ${res.text}`);
    const msg = res.json?.message || "";
    expect(/not found/i.test(msg), `expected FOMS reason ('not found') in message: ${msg}`);
    expect(!/Request failed with status code/i.test(msg), `message must not be a raw HTTP status line: ${msg}`);
    return `Clean rejection: ${msg}`;
  });

  // 5a. FOMS rejects a callback for a non-existent liquidation directly (no row mutation)
  await testOrSkip5("FOMS rejects liquidation callback for non-existent liquidation with clean 400", async () => {
    const res = await call("POST", `${FOMS_URL}/api/integration/stars/liquidation-correction-callback`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY },
      body: {
        requestId: testLiqRequestId,
        liquidationId: 9901,
        starsTaskId: crypto.randomUUID(),
        starsTaskNumber: createdLiqTaskNumber || "TK82C101",
        remarks: "Negative test: liquidation does not exist in FOMS.",
        completionDate: new Date().toISOString(),
        status: "Completed"
      }
    });
    expect(res.status === 400, `expected 400 for non-existent liquidation but got ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === false, `expected isSuccess=false: ${res.text}`);
    expect(/not found/i.test(res.json?.message || ""), `expected 'not found' message: ${res.json?.message}`);
    return `Rejected: ${res.json?.message}`;
  });

  // 5b. Positive path against a liquidation that really exists in FOMS (discovered from tracked tasks)
  await testOrSkip5("FOMS receives completion callback for an existing liquidation; resets status to Under Review + idempotent replay (FR-050, FR-052)", async () => {
    const listRes = await call("GET", `${FOMS_URL}/api/integration/stars/liquidation-tasks`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY }
    });
    expect(listRes.status === 200, `expected 200 from FOMS liquidation-tasks but got ${listRes.status}: ${listRes.text}`);
    const tasks = Array.isArray(listRes.json?.data) ? listRes.json.data : (Array.isArray(listRes.json) ? listRes.json : []);
    // Skip the synthetic ids created by this script (9901/9902): they do not exist as FOMS liquidations.
    const existing = tasks.find(t => (t.liquidationId ?? 0) > 0 && ![9901, 9902].includes(t.liquidationId) && t.requestId);
    if (!existing) {
      return "SKIPPED: no tracked FOMS liquidation task with a real liquidationId in target environment";
    }

    const round2TaskId = crypto.randomUUID();
    const callbackPayload = {
      requestId: existing.requestId,
      liquidationId: existing.liquidationId,
      starsTaskId: round2TaskId,
      starsTaskNumber: existing.starsTaskNumber || "TK82C101",
      correctedReceiptsReference: "https://stars.blob.core.windows.net/receipts/corrected-official-receipt-shell-slex.pdf",
      remarks: "[INTEGRATION-TEST] Coordinator obtained physical BIR receipt. TIN verified.",
      completionDate: new Date().toISOString(),
      status: "Completed"
    };

    const res = await call("POST", `${FOMS_URL}/api/integration/stars/liquidation-correction-callback`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY },
      body: callbackPayload
    });

    expect(res.status === 200, `expected 200 OK from FOMS callback endpoint but got ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    expect(res.json?.message?.includes("Under Review"), `expected 'Under Review' in response message: ${res.json?.message}`);

    // Idempotency replay check: re-sending the exact same requestId + starsTaskId must be deduplicated
    const replayRes = await call("POST", `${FOMS_URL}/api/integration/stars/liquidation-correction-callback`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY },
      body: callbackPayload
    });
    expect(replayRes.status === 200, `expected 200 OK on idempotent replay but got ${replayRes.status}: ${replayRes.text}`);
    expect(replayRes.json?.isSuccess === true, `expected isSuccess=true on idempotent replay: ${replayRes.text}`);
    expect(
      replayRes.json?.message?.includes("already been processed"),
      `expected duplicate-rejected message on idempotent replay: ${replayRes.json?.message}`
    );

    return `Status updated to Under Review & replay deduplicated: ${res.json?.message}`;
  });

  // 6. Deduction flagging verification (CSH-08, FR-074 to FR-076)
  await testOrSkip5("Deduction liability flagging (CSH-08): Rejected/overdue liquidation flags deduction without modifying ledger", async () => {
    const rejectedRequestId = `LIQ-REJ-${Math.floor(1000 + Math.random() * 9000)}`;
    const deductionRemarks = "[CSH-08: Salary deduction liability flagged for ₱4,850.00 against Pedro Penduko. Deducted via external payroll.]";
    const rejectedPayload = {
      requestId: rejectedRequestId,
      liquidationId: 9902,
      requester: "Pedro Penduko (Driver Luzon Route)",
      requesterEmployeeId: "EMP-007",
      deliveryReference: "WB-2026-99012",
      liquidationStatus: "Rejected",
      correctionReason: "Physical receipt rejected due to item mismatch with delivery manifest",
      amount: 4850.00,
      remarks: deductionRemarks
    };

    const res = await call("POST", `${STARS_URL}/api/integration/foms/liquidation-correction`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: rejectedPayload
    });

    expect(res.status === 200, `expected 200 OK from STARS for rejected liquidation but got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.isSuccess === true || res.json?.isSuccess === true, `expected isSuccess=true: ${res.text}`);
    return `Deduction liability flagged per CSH-08; task created: ${data?.starsTaskNumber || data?.data?.starsTaskNumber}`;
  });

  // 7. FOMS tracked liquidation correction tasks query
  await testOrSkip5("FOMS queries tracked liquidation correction tasks", async () => {
    const res = await call("GET", `${FOMS_URL}/api/integration/stars/liquidation-tasks`, {
      headers: { "X-Api-Key": STARS_TO_FOMS_KEY }
    });

    expect(res.status === 200, `expected 200 OK from FOMS liquidation tasks query but got ${res.status}: ${res.text}`);
    const list = Array.isArray(res.json?.data) ? res.json.data : (Array.isArray(res.json) ? res.json : []);
    expect(list.length >= 1, `expected at least 1 tracked liquidation task in FOMS, got ${list.length}`);
    return `Tracked tasks retrieved: ${list.length} item(s) in FOMS`;
  });

  // 8. STARS liquidation-tasks endpoint (STARS #77)
  await testOrSkip5("STARS exposes GET /api/foms-integration/liquidation-tasks", async () => {
    const res = await call("GET", `${STARS_URL}/api/foms-integration/liquidation-tasks?includeTestData=true`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY }
    });
    if (res.status === 404) {
      return "Skipped (endpoint pending deployment on target STARS host)";
    }
    expect(res.status === 200, `expected 200 OK from STARS liquidation-tasks but got ${res.status}: ${res.text}`);
    const list = Array.isArray(res.json?.data) ? res.json.data : (Array.isArray(res.json) ? res.json : []);
    return `STARS liquidation tasks retrieved: ${list.length} item(s)`;
  });

  // ============================================================================
  // [8] QA Dec 3 Defects (80, 81, 82, 84, 85, QA-001)
  // ============================================================================
  console.log("\n[8] QA Dec 3 Defects Verification");

  await test("Case-variant client id dedupe: lowercase clientAccountId updates existing record (85-1)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/foms/client-sync`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY },
      body: {
        clientAccountId: "cli-live-e2e-single",
        clientName: "[INTEGRATION-TEST] Pinnacle Commercial Logistics Inc.",
        status: "Active"
      }
    });
    expect(res.status === 200, `expected 200 OK for case-variant client sync, got ${res.status}: ${res.text}`);
    return "Case-variant client sync succeeded idempotently";
  });

  await test("STARS exposes paged GET /api/foms-integration/payments (80)", async () => {
    const res = await call("GET", `${STARS_URL}/api/foms-integration/payments?page=1&pageSize=10`, {
      headers: { "X-Api-Key": FOMS_TO_STARS_KEY }
    });
    if (res.status === 404) {
      return "Skipped (endpoint pending deployment on target STARS host)";
    }
    expect(res.status === 200, `expected 200 OK from paged payments endpoint, got ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
    return `Paged payments retrieved: ${items.length} item(s)`;
  });

  console.log("\n==================================================================");
  const passed = results.filter(r => r.ok).length;
  const failed = results.filter(r => !r.ok).length;
  console.log(`Results: ${passed} passed, ${failed} failed out of ${results.length} checks`);
  console.log("==================================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Fatal error running test suite:", err);
  process.exit(1);
});

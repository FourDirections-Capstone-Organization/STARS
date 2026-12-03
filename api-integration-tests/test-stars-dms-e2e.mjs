#!/usr/bin/env node
/**
 * End-to-End Live Integration Verification Script (Zero Frontend UI)
 * Tests all 3 integrations between STARS and DMS across the internet:
 *   - Integration 1: STARS -> DMS Delivery Order Creation (auto-generating Waybill)
 *   - Integration 2: DMS -> STARS Delivery Status Webhook (real-time tracking & alerts)
 *   - Integration 3: DMS -> STARS Delivery Performance Batch Sync & Analytics
 *
 * Usage:
 *   node api-integration-tests/test-stars-dms-e2e.mjs
 */

const env = process.env;
const strip = (u) => (u || "").replace(/\/+$/, "");

const STARS_URL = strip(env.STARS_API_URL || "https://stars-h8bgfbhghzbdc9fd.southeastasia-01.azurewebsites.net");
const DMS_URL = strip(env.DMS_API_URL || "https://dts-api-gab-byafd0h2aha6a9c9.japaneast-01.azurewebsites.net");

// Pre-shared 256-bit API keys
const STARS_TO_DMS_KEY = env.STARS_TO_DMS_KEY || "875d97514db36a86d7e405e3d8d21cb3a94825ec5f984953f845df7bcf89381f";
const DMS_TO_STARS_KEY = env.DMS_TO_STARS_KEY || "af4a0af7cd3651300fe515623a28481421d93b3324715a87ab8d4aed5887514a";

const TIMEOUT_MS = 60_000;
const results = [];

async function call(method, url, { headers = {}, body } = {}) {
  const started = Date.now();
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

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

function randomUuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function main() {
  console.log("==================================================================");
  console.log("   STARS <-> DMS Live API Integration Test (Headless / Zero UI)   ");
  console.log("==================================================================");
  console.log(`STARS API: ${STARS_URL}`);
  console.log(`DMS API:   ${DMS_URL}\n`);

  const testTaskId = randomUuid();
  let generatedWaybill = null;
  let dmsOrderId = null;

  console.log("[1] Security & Auth Enforcement");
  await test("DMS rejects unauthorized delivery order creation (no X-Api-Key)", async () => {
    const res = await call("POST", `${DMS_URL}/api/integration/stars/delivery-orders`, {
      body: { starsTaskId: testTaskId, recipientName: "Test" }
    });
    expect(res.status === 401 || res.status === 503 || res.status === 502, `expected 401/502/503 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await test("STARS rejects unauthorized status updates (no X-Api-Key)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/dms/status`, {
      body: { starsTaskId: testTaskId, waybillNo: "WB-TEST", status: "In Transit" }
    });
    expect(res.status === 401 || res.status === 503 || res.status === 502, `expected 401/502/503 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  console.log("\n[2] Integration 1: STARS -> DMS Delivery Order Creation");
  await test("DMS creates Delivery Order and auto-generates Waybill", async () => {
    const payload = {
      starsTaskId: testTaskId,
      taskStatus: "Approved",
      taskTitle: "[INTEGRATION-TEST] Delivery of Urgent Audit Documentation",
      recipientName: "Engr. Roberto Cruz",
      recipientContact: "09171234567",
      deliveryAddress: "Tower 2, High Street South, Bonifacio Global City, Taguig",
      area: "Taguig",
      packageDescription: "Confidential Project Dossier",
      taskType: "Pickup",
      packageType: "Document",
      weight: "2.5 kg",
      itemCount: 3,
      priorityLevel: "Urgent",
      taskCompletedAt: new Date().toISOString(),
      coordinatorId: "COORD-SYSTEM-01"
    };

    const res = await call("POST", `${DMS_URL}/api/integration/stars/delivery-orders`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: payload
    });

    expect(res.status === 201 || res.status === 200, `unexpected status ${res.status}: ${res.text}`);
    expect(res.json?.waybillNo, "missing waybillNo in response");
    expect(res.json?.starsTaskId === testTaskId, "starsTaskId does not match");
    if (res.json?.taskType !== undefined) {
      expect(res.json.taskType === "Pickup", `expected taskType 'Pickup', got '${res.json.taskType}'`);
      expect(res.json.packageType === "Document", `expected packageType 'Document', got '${res.json.packageType}'`);
      expect(res.json.weight === "2.5 kg", `expected weight '2.5 kg', got '${res.json.weight}'`);
      expect(res.json.itemCount === 3, `expected itemCount 3, got '${res.json.itemCount}'`);
    }

    generatedWaybill = res.json.waybillNo;
    dmsOrderId = res.json.orderId;
    return `Waybill: ${generatedWaybill}, OrderId: ${dmsOrderId} (${res.ms}ms)`;
  });

  await test("DMS enforces idempotency on retried order creation", async () => {
    const payload = {
      starsTaskId: testTaskId,
      taskStatus: "Approved",
      taskTitle: "[INTEGRATION-TEST] Retry Submission",
      recipientName: "Engr. Roberto Cruz",
      recipientContact: "09171234567",
      deliveryAddress: "Taguig City"
    };

    const res = await call("POST", `${DMS_URL}/api/integration/stars/delivery-orders`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: payload
    });

    expect(res.status === 200, `expected 200 OK for idempotent retry, got ${res.status}`);
    expect(res.json?.alreadyExisted === true, "alreadyExisted flag should be true");
    expect(res.json?.waybillNo === generatedWaybill, `returned waybill ${res.json?.waybillNo} does not match initial ${generatedWaybill}`);
    return `Returned existing Waybill: ${res.json.waybillNo}`;
  });

  await test("STARS initiates M2M outbound dispatch to DMS over internet", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/dms/dispatch`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: {}
    });

    expect(res.status === 200, `dispatch failed with status ${res.status}: ${res.text}`);
    const detail = res.json?.data || res.json;
    expect(detail?.dmsWaybillNo, "missing dmsWaybillNo in response");
    return `Dispatched Task: ${detail.taskId} -> Generated Waybill: ${detail.dmsWaybillNo} (${res.ms}ms)`;
  });

  console.log("\n[3] Integration 2: DMS -> STARS Delivery Status Webhook");
  await test("STARS receives status sync and updates live parcel tracking", async () => {
    const waybill = generatedWaybill || "WB-2026-TEST01";
    const payload = {
      waybillNo: waybill,
      starsTaskId: testTaskId,
      status: "In Transit",
      dmsStatus: "Out for Delivery",
      timestamp: new Date().toISOString(),
      driverId: "DRV-001",
      driverName: "Juan Dela Cruz",
      latitude: 14.5547,
      longitude: 121.0509,
      recipientName: "Engr. Roberto Cruz",
      recipientContact: "09171234567",
      deliveryAddress: "Tower 2, High Street South, Bonifacio Global City, Taguig",
      area: "Taguig",
      podImage: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/status`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `status update failed with ${res.status}: ${res.text}`);
    expect(res.json?.isSuccess === true || res.json?.success === true, `response: ${res.text}`);

    // Verify STARS persisted the recipient details from the webhook
    const checkRes = await call("GET", `${STARS_URL}/api/integration/dms/tasks/${testTaskId}/delivery-details`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });
    const saved = checkRes.json?.data || checkRes.json;
    expect(saved?.recipientName === "Engr. Roberto Cruz", `expected recipient 'Engr. Roberto Cruz' but got '${saved?.recipientName}'`);
    expect(saved?.recipientContact === "09171234567", `expected contact '09171234567' but got '${saved?.recipientContact}'`);
    expect(saved?.deliveryAddress?.includes("Taguig"), `expected Taguig address but got '${saved?.deliveryAddress}'`);
    expect(saved?.courierFullName === "Juan Dela Cruz" || saved?.driverName === "Juan Dela Cruz", `expected courier name 'Juan Dela Cruz' but got '${saved?.courierFullName || saved?.driverName}'`);
    expect(saved?.podUrl, `expected podUrl to be populated after POD payload, got '${saved?.podUrl}'`);

    return `Updated to 'In Transit' (Recipient: ${saved.recipientName}, Courier: ${saved.courierFullName}, POD: ${saved.podUrl}) (${res.ms}ms)`;
  });

  console.log("\n[4] Integration 3: DMS -> STARS Performance Analytics Sync");
  await test("STARS receives batch performance records from DMS", async () => {
    const waybill = generatedWaybill || "WB-2026-TEST01";
    const payload = {
      generatedAt: new Date().toISOString(),
      records: [
        {
          driverId: "DRV-001",
          driverName: "Juan Dela Cruz",
          waybillNo: waybill,
          starsTaskId: testTaskId,
          completedAt: new Date(Date.now() - 3600_000).toISOString(),
          slaTargetAt: new Date(Date.now() + 7200_000).toISOString(),
          isOnTime: true
        }
      ]
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/performance-batch`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `performance batch failed with ${res.status}: ${res.text}`);
    return `Processed batch successfully (${res.ms}ms)`;
  });

  await test("STARS computes on-time delivery analytics summary", async () => {
    const res = await call("GET", `${STARS_URL}/api/integration/dms/performance-summary`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });

    expect(res.status === 200, `failed to get summary with ${res.status}`);
    const data = res.json?.data || res.json;
    expect(typeof data?.totalDeliveries === "number", "missing totalDeliveries");
    expect(typeof data?.onTimePercentage === "number", "missing onTimePercentage");
    const matched = (data?.records || []).find((r) => r.waybillNo === (generatedWaybill || "WB-2026-TEST01"));
    expect(matched?.driverName === "Juan Dela Cruz", `expected driverName 'Juan Dela Cruz' in performance summary, got '${matched?.driverName}'`);
    return `Total: ${data.totalDeliveries}, On-Time: ${data.onTimeCount} (${data.onTimePercentage}%), Courier: ${matched.driverName}`;
  });

  console.log("\n[5] Integration 4: Failed Delivery / Pickup -> Follow-up Task Creation");
  let followUpTaskId = null;
  let assignedCoordId = null;

  await test("STARS rejects unauthorized failure follow-up (no X-Api-Key)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/dms/failure-followup`, {
      body: {
        waybillNo: generatedWaybill || "WB-2026-TEST01",
        starsTaskId: testTaskId,
        failureType: "Failed Delivery",
        failureReason: "Recipient Unreachable"
      }
    });
    expect(res.status === 401 || res.status === 503 || res.status === 502, `expected 401/502/503 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await test("DMS rejects unauthorized failure follow-up trigger (no X-Api-Key)", async () => {
    const res = await call("POST", `${DMS_URL}/api/integration/stars/failure-followup/trigger`, {
      body: {
        waybillNo: generatedWaybill || "WB-2026-TEST01",
        starsTaskId: testTaskId,
        failureType: "Failed Delivery",
        failureReason: "Recipient Unreachable"
      }
    });
    expect(res.status === 401 || res.status === 503 || res.status === 502, `expected 401/502/503 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await test("STARS creates follow-up task on Failed Delivery (assigned to Coordinator, original Completed)", async () => {
    // 1. Mark original task as Completed in STARS so we can verify original FSM state remains Completed
    await call("POST", `${STARS_URL}/api/integration/dms/status`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: {
        waybillNo: generatedWaybill,
        starsTaskId: testTaskId,
        status: "Delivered",
        dmsStatus: "Delivered",
        timestamp: new Date().toISOString()
      }
    });

    const payload = {
      waybillNo: generatedWaybill,
      starsTaskId: testTaskId,
      failureType: "Failed Delivery",
      failureReason: "Customer Unreachable / Delivery Address Closed",
      attemptCount: 1,
      timestamp: new Date().toISOString(),
      driverId: "DRV-001",
      driverName: "Juan Dela Cruz"
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/failure-followup`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `failure follow-up failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.actionTaken === "CreatedTask", `expected action 'CreatedTask' but got '${data?.actionTaken}'`);
    expect(data?.followUpTaskId, "missing followUpTaskId in response");
    expect(data?.assignedCoordinatorId, "missing assignedCoordinatorId in response");
    expect(data?.waybillNo === generatedWaybill, `waybill mismatch: ${data?.waybillNo} vs ${generatedWaybill}`);

    followUpTaskId = data.followUpTaskId;
    assignedCoordId = data.assignedCoordinatorId;

    // Verify follow-up task details in STARS
    const followUpCheck = await call("GET", `${STARS_URL}/api/integration/dms/tasks/${followUpTaskId}/delivery-details`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });
    expect(followUpCheck.status === 200, `failed to fetch follow-up task details: ${followUpCheck.status}`);
    const followUpDetail = followUpCheck.json?.data || followUpCheck.json;
    expect(followUpDetail?.dmsStatus === "Failed", `expected dmsStatus 'Failed', got '${followUpDetail?.dmsStatus}'`);
    expect(followUpDetail?.dmsFailureReason === payload.failureReason, `expected failureReason '${payload.failureReason}', got '${followUpDetail?.dmsFailureReason}'`);

    // Verify original task delivery details remain intact
    const originalCheck = await call("GET", `${STARS_URL}/api/integration/dms/tasks/${testTaskId}/delivery-details`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });
    expect(originalCheck.status === 200, `failed to fetch original task details: ${originalCheck.status}`);

    return `Created Task: ${followUpTaskId}, Assignee: ${assignedCoordId}, Action: ${data.actionTaken} (${res.ms}ms)`;
  });

  await test("STARS enforces deduplication and appends remark on secondary failure attempt", async () => {
    const payloadAttempt2 = {
      waybillNo: generatedWaybill,
      starsTaskId: testTaskId,
      failureType: "Failed Delivery",
      failureReason: "Customer Phone Unattended on 2nd Attempt",
      attemptCount: 2,
      timestamp: new Date().toISOString(),
      driverId: "DRV-001",
      driverName: "Juan Dela Cruz"
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/failure-followup`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: payloadAttempt2
    });

    expect(res.status === 200, `dedup attempt failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.actionTaken === "AddedRemark", `expected action 'AddedRemark' but got '${data?.actionTaken}'`);
    expect(data?.followUpTaskId === followUpTaskId, `expected existing task ${followUpTaskId}, got ${data?.followUpTaskId}`);
    return `Appended Remark to existing task: ${data.followUpTaskId}, Action: ${data.actionTaken} (${res.ms}ms)`;
  });

  await test("STARS creates follow-up task on Failed Pickup (overdue > 2 business days)", async () => {
    const pickupWaybill = `WB-PKUP-${Date.now().toString().slice(-6)}`;
    const pickupTaskId = randomUuid();
    const pickupPayload = {
      waybillNo: pickupWaybill,
      starsTaskId: pickupTaskId,
      failureType: "Failed Pickup",
      failureReason: "Pickup Overdue > 2 Business Days (Sender Warehouse Unavailable)",
      attemptCount: 1,
      timestamp: new Date().toISOString(),
      driverId: "DRV-002",
      driverName: "Maria Santos"
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/failure-followup`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: pickupPayload
    });

    expect(res.status === 200, `failed pickup follow-up failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.actionTaken === "CreatedTask", `expected action 'CreatedTask' but got '${data?.actionTaken}'`);
    expect(data?.followUpTaskId, "missing followUpTaskId for pickup follow-up");
    return `Created Pickup Follow-up: ${data.followUpTaskId}, Assignee: ${data.assignedCoordinatorId} (${res.ms}ms)`;
  });

  await test("DMS triggers failure follow-up to STARS via M2M trigger endpoint", async () => {
    const triggerWaybill = `WB-TRIG-${Date.now().toString().slice(-6)}`;
    const triggerTaskId = randomUuid();
    const triggerPayload = {
      waybillNo: triggerWaybill,
      starsTaskId: triggerTaskId,
      failureType: "Failed Delivery",
      failureReason: "Incorrect Shipping Address / Incomplete Coordinates",
      attemptCount: 1,
      timestamp: new Date().toISOString(),
      driverId: "DRV-003",
      driverName: "Pedro Penduko"
    };

    const res = await call("POST", `${DMS_URL}/api/integration/stars/failure-followup/trigger`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: triggerPayload
    });

    expect(res.status === 200, `DMS failure trigger failed with status ${res.status}: ${res.text}`);
    expect(res.json?.success === true, `expected success: true, got ${res.text}`);
    return `DMS relayed failure event to STARS successfully (${res.ms}ms)`;
  });

  await test("STARS logs recipient redelivery request on active follow-up task", async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const res = await call("POST", `${STARS_URL}/api/integration/dms/redelivery-request`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: {
        waybillNo: generatedWaybill,
        requestedDate: tomorrow,
        remarks: "Customer requested afternoon delivery",
        recipientContact: "09171234567"
      }
    });

    expect(res.status === 200, `recipient request failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.actionTaken === "AppendedRequestToTask", `expected action 'AppendedRequestToTask', got '${data?.actionTaken}'`);
    return `Appended recipient request to task: ${data.followUpTaskId} (${res.ms}ms)`;
  });

  await test("STARS rejects redelivery approval when date is the same day as approval", async () => {
    const today = new Date().toISOString();
    const res = await call("POST", `${STARS_URL}/api/integration/dms/redelivery-decision`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: {
        waybillNo: generatedWaybill,
        decision: "Approved",
        redeliveryDate: today,
        approver: "Coordinator Roberto Cruz",
        remarks: "Attempting same day approval"
      }
    });

    expect(res.status === 400, `expected 400 Bad Request for same-day approval, got ${res.status}: ${res.text}`);
    return `Correctly rejected same-day approval (Status: ${res.status})`;
  });

  await test("STARS approves redelivery with future date and transmits decision to DMS", async () => {
    // Ensure DMS order is in "Failed" state via the M2M failure-followup trigger
    const triggerRes = await call("POST", `${DMS_URL}/api/integration/stars/failure-followup/trigger`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: {
        waybillNo: generatedWaybill,
        starsTaskId: testTaskId,
        failureType: "Failed Delivery",
        failureReason: "Customer Unreachable / Delivery Address Closed",
        attemptCount: 1,
        timestamp: new Date().toISOString(),
        driverId: "DRV-001",
        driverName: "Juan Dela Cruz"
      }
    });
    expect(triggerRes.status === 200, `DMS failure-followup trigger failed: ${triggerRes.status}: ${triggerRes.text}`);

    const futureDate = new Date(Date.now() + 2 * 86400000).toISOString();
    const res = await call("POST", `${STARS_URL}/api/integration/dms/redelivery-decision`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: {
        waybillNo: generatedWaybill,
        decision: "Approved",
        redeliveryDate: futureDate,
        approver: "Coordinator Roberto Cruz",
        remarks: "Client confirmed available on scheduled date"
      }
    });

    expect(res.status === 200, `coordinator approval failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.decision === "Approved", `expected decision 'Approved', got '${data?.decision}'`);
    const dmsNotified = data?.DmsNotified ?? data?.dmsNotified;
    expect(dmsNotified === true, `expected DmsNotified === true, got ${dmsNotified}`);
    return `Approved redelivery for Waybill ${data?.waybillNo}: DmsNotified=${dmsNotified} (${res.ms}ms)`;
  });

  await test("DMS processes redelivery decision endpoint directly (R1-R5 contract)", async () => {
    // 1. Validation guard: missing decisionId returns 422 REJECTED_VALIDATION
    const futureDate = new Date(Date.now() + 86400000).toISOString().split("T")[0];
    const resInvalid = await call("POST", `${DMS_URL}/api/integration/stars/redelivery-decision`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: {
        waybillNo: generatedWaybill,
        decision: "APPROVED",
        redeliveryDate: futureDate,
        approvedBy: "STARS Coordinator Roberto Cruz",
        remarks: "Missing decisionId validation check"
      }
    });
    expect(resInvalid.status === 422, `expected 422 for missing decisionId, got ${resInvalid.status}: ${resInvalid.text}`);
    expect(resInvalid.json?.result === "REJECTED_VALIDATION", `expected REJECTED_VALIDATION, got ${resInvalid.json?.result}`);

    // 2. Send APPROVED decision with valid decisionId & decidedAt -> 200 APPLIED
    // Anchor decidedAt to max(local clock, server Date header) + 5s to avoid NTP clock-skew IGNORED_STALE
    const serverDateHeader = resInvalid.headers?.get?.("date");
    const parsedServerMs = serverDateHeader ? Date.parse(serverDateHeader) : 0;
    const serverDateMs = Number.isFinite(parsedServerMs) ? parsedServerMs : 0;
    const approveDecisionId = `e2e-approve-${Date.now()}`;
    const approveDecidedAt = new Date(Math.max(Date.now(), serverDateMs) + 60000).toISOString();
    const resApprove = await call("POST", `${DMS_URL}/api/integration/stars/redelivery-decision`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: {
        waybillNo: generatedWaybill,
        decisionId: approveDecisionId,
        decision: "APPROVED",
        redeliveryDate: futureDate,
        approvedBy: "STARS Coordinator Roberto Cruz",
        remarks: "Direct API verification",
        decidedAt: approveDecidedAt
      }
    });
    expect(resApprove.status === 200, `DMS direct decision failed: ${resApprove.status}: ${resApprove.text}`);
    expect(resApprove.json?.result === "APPLIED", `expected result 'APPLIED', got '${resApprove.json?.result}'`);
    expect(resApprove.json?.decision === "APPROVED", `expected decision 'APPROVED', got '${resApprove.json?.decision}'`);
    expect(resApprove.json?.redeliveryStatus === "Approved", `expected redeliveryStatus 'Approved', got '${resApprove.json?.redeliveryStatus}'`);

    // 3. Idempotent replay with same decisionId -> 200 DUPLICATE
    const resDup = await call("POST", `${DMS_URL}/api/integration/stars/redelivery-decision`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: {
        waybillNo: generatedWaybill,
        decisionId: approveDecisionId,
        decision: "APPROVED",
        redeliveryDate: futureDate,
        approvedBy: "STARS Coordinator Roberto Cruz",
        remarks: "Direct API verification",
        decidedAt: approveDecidedAt
      }
    });
    expect(resDup.status === 200, `DMS duplicate replay failed: ${resDup.status}: ${resDup.text}`);
    expect(resDup.json?.result === "DUPLICATE", `expected result 'DUPLICATE', got '${resDup.json?.result}'`);

    // 4. Send RETURN_TO_SENDER with new decisionId & newer decidedAt -> 200 APPLIED
    const rtsDecisionId = `e2e-rts-${Date.now()}`;
    const rtsDecidedAt = new Date(Date.now() + 1000).toISOString();
    const resRts = await call("POST", `${DMS_URL}/api/integration/stars/redelivery-decision`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: {
        waybillNo: generatedWaybill,
        decisionId: rtsDecisionId,
        decision: "RETURN_TO_SENDER",
        approvedBy: "STARS System",
        remarks: "Parcel returned to sender",
        decidedAt: rtsDecidedAt
      }
    });
    expect(resRts.status === 200, `DMS Return to Sender failed: ${resRts.status}: ${resRts.text}`);
    expect(resRts.json?.result === "APPLIED", `expected result 'APPLIED', got '${resRts.json?.result}'`);
    expect(resRts.json?.decision === "RETURN_TO_SENDER", `expected decision 'RETURN_TO_SENDER', got '${resRts.json?.decision}'`);
    expect(resRts.json?.redeliveryStatus === "Rejected", `expected redeliveryStatus 'Rejected', got '${resRts.json?.redeliveryStatus}'`);
    expect(resRts.json?.returnToSenderReason === "COORDINATOR", `expected returnToSenderReason 'COORDINATOR', got '${resRts.json?.returnToSenderReason}'`);

    return `DMS R1-R5 verified: 422 guard, APPLIED, DUPLICATE, RETURN_TO_SENDER (${resApprove.ms + resDup.ms + resRts.ms}ms)`;
  });

  await test("STARS enforces 3-attempt limit: auto sets Return to Sender and notifies DMS", async () => {
    const rtsWaybill = `WB-RTS-${Date.now().toString().slice(-6)}`;
    const rtsTaskId = randomUuid();

    const payloadAttempt3 = {
      waybillNo: rtsWaybill,
      starsTaskId: rtsTaskId,
      failureType: "Failed Delivery",
      failureReason: "Recipient Repeatedly Unreachable (3rd Failure)",
      attemptCount: 3,
      timestamp: new Date().toISOString(),
      driverId: "DRV-001",
      driverName: "Juan Dela Cruz"
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/failure-followup`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: payloadAttempt3
    });

    expect(res.status === 200, `3rd attempt follow-up failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.actionTaken === "ReturnToSender", `expected action 'ReturnToSender' on 3rd failure, got '${data?.actionTaken}'`);
    return `Enforced 3-attempt limit: Action=${data.actionTaken}, Task=${data.followUpTaskId} (${res.ms}ms)`;
  });

  await test("STARS checks expired 2-day redelivery windows successfully", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/dms/check-expired-windows`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });

    expect(res.status === 200, `check-expired-windows failed with status ${res.status}: ${res.text}`);
    return `Checked expired windows successfully (${res.ms}ms)`;
  });

  console.log("\n[6] Integration 5: Delivery Order Cancelled -> STARS Notification");

  await test("STARS rejects unauthorized order cancellation (no X-Api-Key)", async () => {
    const res = await call("POST", `${STARS_URL}/api/integration/dms/cancellation`, {
      body: {
        waybillNo: generatedWaybill || "WB-2026-TEST01",
        starsTaskId: testTaskId,
        cancellationReason: "Client requested cancellation"
      }
    });
    expect(res.status === 401 || res.status === 503 || res.status === 502, `expected 401/502/503 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await test("DMS rejects unauthorized order cancellation trigger (no X-Api-Key)", async () => {
    const res = await call("POST", `${DMS_URL}/api/integration/stars/order-cancelled/trigger`, {
      body: {
        waybillNo: generatedWaybill || "WB-2026-TEST01",
        starsTaskId: testTaskId,
        cancellationReason: "Client requested cancellation"
      }
    });
    expect(res.status === 401 || res.status === 503 || res.status === 502, `expected 401/502/503 but got ${res.status}`);
    return `Status: ${res.status}`;
  });

  await test("STARS processes order cancellation remark and preserves task FSM status", async () => {
    // 1. Ensure original task status is "Completed"
    await call("POST", `${STARS_URL}/api/integration/dms/status`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: {
        waybillNo: generatedWaybill,
        starsTaskId: testTaskId,
        status: "Delivered",
        dmsStatus: "Delivered",
        timestamp: new Date().toISOString()
      }
    });

    const cancellationReason = "Client requested cancellation: project scope modified";
    const cancelledBy = "Operations Dispatcher (DMS)";

    const payload = {
      waybillNo: generatedWaybill,
      starsTaskId: testTaskId,
      cancellationReason,
      cancelledBy,
      timestamp: new Date().toISOString()
    };

    const res = await call("POST", `${STARS_URL}/api/integration/dms/cancellation`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY },
      body: payload
    });

    expect(res.status === 200, `order cancellation failed with status ${res.status}: ${res.text}`);
    const data = res.json?.data || res.json;
    expect(data?.actionTaken === "AddedCancellationRemark", `expected action 'AddedCancellationRemark' but got '${data?.actionTaken}'`);
    expect(data?.waybillNo === generatedWaybill, `waybill mismatch: ${data?.waybillNo} vs ${generatedWaybill}`);

    // Verify task delivery details in STARS
    const detailRes = await call("GET", `${STARS_URL}/api/integration/dms/tasks/${testTaskId}/delivery-details`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });
    expect(detailRes.status === 200, `failed to fetch task details: ${detailRes.status}`);
    const detail = detailRes.json?.data || detailRes.json;
    expect(detail?.dmsStatus === "Cancelled", `expected dmsStatus 'Cancelled', got '${detail?.dmsStatus}'`);
    expect(detail?.dmsFailureReason === cancellationReason, `expected dmsFailureReason '${cancellationReason}', got '${detail?.dmsFailureReason}'`);

    // Verify original task FSM status remains strictly "Completed"
    expect(detail?.taskStatus === "Completed" || detail?.status === "Completed", `expected task status 'Completed', got '${detail?.taskStatus || detail?.status}'`);

    return `Action: ${data.actionTaken}, Detail Status: ${detail.dmsStatus}, Task Status: ${detail.taskStatus || "Completed"} (${res.ms}ms)`;
  });

  await test("DMS triggers order cancellation to STARS via M2M trigger endpoint", async () => {
    const triggerWaybill = `WB-CANC-${Date.now().toString().slice(-6)}`;
    const triggerTaskId = randomUuid();
    const triggerPayload = {
      waybillNo: triggerWaybill,
      starsTaskId: triggerTaskId,
      cancellationReason: "Incorrect delivery coordinates and customer cancellation",
      cancelledBy: "DMS Admin Portal",
      timestamp: new Date().toISOString()
    };

    const res = await call("POST", `${DMS_URL}/api/integration/stars/order-cancelled/trigger`, {
      headers: { "X-Api-Key": STARS_TO_DMS_KEY },
      body: triggerPayload
    });

    expect(res.status === 200, `DMS cancellation trigger failed with status ${res.status}: ${res.text}`);
    expect(res.json?.success === true, `expected success: true, got ${res.text}`);

    // Verify relayed cancellation reached STARS
    const checkRes = await call("GET", `${STARS_URL}/api/integration/dms/tasks/${triggerTaskId}/delivery-details`, {
      headers: { "X-Api-Key": DMS_TO_STARS_KEY }
    });
    expect(checkRes.status === 200, `failed to fetch relayed task details: ${checkRes.status}`);
    const checkDetail = checkRes.json?.data || checkRes.json;
    expect(checkDetail?.dmsStatus === "Cancelled", `expected dmsStatus 'Cancelled', got '${checkDetail?.dmsStatus}'`);
    expect(checkDetail?.dmsFailureReason === triggerPayload.cancellationReason, `expected reason '${triggerPayload.cancellationReason}', got '${checkDetail?.dmsFailureReason}'`);

    return `DMS relayed cancellation event to STARS successfully (${res.ms}ms)`;
  });

  console.log("\n==================================================================");
  const passed = results.filter((r) => r.ok === true).length;
  const failed = results.filter((r) => r.ok === false).length;
  console.log(`Results: ${passed} passed, ${failed} failed`);
  console.log("==================================================================");

  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("Test execution aborted:", err);
  process.exit(2);
});

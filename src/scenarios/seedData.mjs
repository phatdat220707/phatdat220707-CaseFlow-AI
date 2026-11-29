import {
  addUpdate, changeCaseStatus, changeOwnerAvailability, createCase, proposeHandoff, respondToHandoff,
} from '../domain/caseEngine.mjs';

export function createSeedData(now = new Date()) {
  const offset = minutes => new Date(new Date(now).getTime() + minutes * 60_000).toISOString();
  const people = [
    { id: 'maya', name: 'Maya Lin', department: 'Client Operations', availability: 'AVAILABLE', backupOwnerId: 'daniel' },
    { id: 'daniel', name: 'Daniel Ho', department: 'Client Operations', availability: 'AVAILABLE', backupOwnerId: 'maya' },
    { id: 'priya', name: 'Priya Nair', department: 'Service Coordination', availability: 'BUSY', backupOwnerId: 'sofia' },
    { id: 'kenji', name: 'Kenji Sato', department: 'Service Coordination', availability: 'AVAILABLE', backupOwnerId: 'sofia' },
    { id: 'sofia', name: 'Sofia Alvarez', department: 'Service Coordination', availability: 'AVAILABLE', backupOwnerId: 'priya' },
  ];

  const update = (record, message, minutes) => addUpdate(record, { kind: 'meaningful', message }, offset(minutes));
  function open(id, title, requester, priority, owner, nextAction, age, eta) {
    return createCase({ id, title, requester, priority, owner, nextAction, expectedCompletionAt: offset(eta) }, offset(-age));
  }

  let outage = open('CF-1042', 'HVAC and power outage', 'CivicGrid Operations', 'P1_CRITICAL', people[0],
    'Confirm the affected zones and send the requester an initial assessment.', 270, 120);
  outage = addUpdate(outage, { kind: 'auto_acknowledgment', message: 'Automated receipt sent to the requester.' }, offset(-270));

  let billing = open('CF-1041', 'Service charge dispute', 'Northstar Field Ops', 'P2_HIGH', people[1],
    'Confirm whether two site visits were billed against the same work order.', 225, 360);
  billing = update(billing, 'Shared the disputed line items with the requester and confirmed the review scope.', -207);
  billing = proposeHandoff(billing, {
    targetDepartment: 'Billing & Finance', summary: 'Review potential duplicate visit charges.',
    nextAction: 'Reconcile the two invoice lines against the visit logs.', expectedCompletionAt: offset(360), slaMinutes: 60,
  }, offset(-150));

  let elevator = open('CF-1040', 'Elevator telemetry inspection', 'Metro Facilities', 'P2_HIGH', people[2],
    'Review the sensor logs and confirm the inspection result.', 1700, -360);
  elevator = update(elevator, 'Collected controller logs. Sensor validation is in progress.', -1680);

  let vendor = open('CF-1039', 'Loading dock door repair', 'Juniper Works Services', 'P2_HIGH', people[3],
    'Confirm the vendor’s arrival window with the requester.', 330, 250);
  vendor = update(vendor, 'Confirmed the damaged latch and arranged a technician visit.', -312);
  vendor = proposeHandoff(vendor, {
    targetDepartment: 'Vendor Dispatch', summary: 'A technician is needed to replace the damaged latch.',
    nextAction: 'Confirm the vendor’s arrival window with the requester.', expectedCompletionAt: offset(250), slaMinutes: 60,
  }, offset(-270));
  vendor = respondToHandoff(vendor, vendor.handoffs.at(-1).id, { action: 'accept' }, offset(-249));
  people[3] = { ...people[3], availability: 'UNAVAILABLE' };
  vendor = changeOwnerAvailability(vendor, people[3], offset(-55));

  let healthy = open('CF-1038', 'Water pressure verification', 'Blue Finch Estates', 'P3_STANDARD', people[4],
    'Schedule a second pressure reading.', 130, 360);
  healthy = update(healthy, 'Confirmed the affected zone and scheduled a technician for a repeat reading.', -118);
  healthy = proposeHandoff(healthy, {
    targetDepartment: 'Field Engineering', summary: 'Verify pressure under typical site load.',
    nextAction: 'Record a second pressure reading during the afternoon shift.', expectedCompletionAt: offset(360), slaMinutes: 60,
  }, offset(-106));
  healthy = respondToHandoff(healthy, healthy.handoffs.at(-1).id, { action: 'accept' }, offset(-92));

  let resolved = open('CF-1037', 'Completed access audit', 'Maple Span Logistics', 'P3_STANDARD', people[4],
    'Verify the revised access list with site operations.', 335, -60);
  resolved = update(resolved, 'Confirmed the corrected roster and shared the audit results with the requester.', -325);
  resolved = changeCaseStatus(resolved, { status: 'RESOLVED', nextAction: 'Audit complete. No further action required.' }, offset(-80));

  return { cases: [outage, billing, elevator, vendor, healthy, resolved], people };
}

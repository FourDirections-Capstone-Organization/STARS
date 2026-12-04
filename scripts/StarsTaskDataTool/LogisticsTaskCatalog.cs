using Backend.Models.Enums;

namespace StarsTaskDataTool;

/// <summary>
/// The kind of logistics work a task belongs to. Each maps to one of the three canonical STARS
/// departments (DepartmentService.SeedDefaultDepartmentsAsync) and to the employee role that does it.
/// </summary>
public enum WorkStream
{
    /// <summary>Coordinator &amp; Customer Service Team - client coordination, bookings, SLA escalations.</summary>
    Coordination,
    /// <summary>Coordinator &amp; Customer Service Team - Accountant billing, collections, liquidation.</summary>
    Billing,
    /// <summary>Dispatch Team - Dispatcher fleet dispatching, routing, linehaul, vehicle upkeep.</summary>
    Dispatch,
    /// <summary>Forwarding Team - Encoder waybill/manifest encoding, POD reconciliation.</summary>
    Encoding,
    /// <summary>Forwarding Team - Courier pickups, deliveries, airline cargo forwarding, port clearance.</summary>
    Courier
}

public enum DepartmentKind { CoordinationAndCustomerService, Dispatch, Forwarding }

public sealed record TaskTemplate(string Title, string Description, string ProgressNote, string Completion);

public sealed record AttachmentSpec(string FileStem, string Extension, string Description);

/// <summary>
/// Curated Philippine logistics and transportation content used to build realistic STARS tasks.
/// Placeholders: {hub}, {hub2}, {client}, {qty}, {ref}. No string may contain the word "test",
/// "dummy" or start with "[Pre-Delivery]" (the runner re-checks every generated string).
/// </summary>
public static class LogisticsTaskCatalog
{
    public static readonly string[] Hubs =
    {
        "Manila", "Quezon City", "Makati", "Calamba", "Clark", "Subic",
        "Cebu", "Iloilo", "Cagayan de Oro", "Davao"
    };

    public static readonly Dictionary<string, string> HubCodes = new()
    {
        ["Manila"] = "MNL", ["Quezon City"] = "QC", ["Makati"] = "MKT", ["Calamba"] = "CLB",
        ["Clark"] = "CRK", ["Subic"] = "SBC", ["Cebu"] = "CEB", ["Iloilo"] = "ILO",
        ["Cagayan de Oro"] = "CGY", ["Davao"] = "DVO"
    };

    /// <summary>Fictional client accounts (not real companies).</summary>
    public static readonly string[] Clients =
    {
        "Northpoint Retail Corp.", "Island Fresh Distributors", "Mabuhay Home Appliances",
        "Bayanihan Pharma Supply", "Southern Cross Hardware", "Lakbay Apparel Trading",
        "Pacific Agri Ventures", "Metro Office Essentials", "Visayas Marine Parts",
        "Kalinaw Food Products", "Bluewave Electronics PH", "Sampaguita Beverages Inc."
    };

    public static WorkStream StreamForRole(UserRole role) => role switch
    {
        UserRole.Dispatcher => WorkStream.Dispatch,
        UserRole.Encoder => WorkStream.Encoding,
        UserRole.Courier => WorkStream.Courier,
        UserRole.Accountant => WorkStream.Billing,
        _ => WorkStream.Coordination
    };

    public static DepartmentKind KindForDepartmentName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return DepartmentKind.CoordinationAndCustomerService;
        if (name.Contains("Dispatch", StringComparison.OrdinalIgnoreCase)) return DepartmentKind.Dispatch;
        if (name.Contains("Forward", StringComparison.OrdinalIgnoreCase)) return DepartmentKind.Forwarding;
        return DepartmentKind.CoordinationAndCustomerService;
    }

    public static WorkStream[] StreamsForDepartment(DepartmentKind kind) => kind switch
    {
        DepartmentKind.Dispatch => new[] { WorkStream.Dispatch },
        DepartmentKind.Forwarding => new[] { WorkStream.Encoding, WorkStream.Courier },
        _ => new[] { WorkStream.Coordination, WorkStream.Billing }
    };

    // ------------------------------------------------------------------------------------------
    // Task templates
    // ------------------------------------------------------------------------------------------

    public static readonly Dictionary<WorkStream, TaskTemplate[]> Templates = new()
    {
        [WorkStream.Dispatch] = new TaskTemplate[]
        {
            new("Dispatch linehaul trucks for {hub} to {hub2} hub transfer",
                "Allocate and dispatch {qty} linehaul trucks for the scheduled {hub} to {hub2} hub-to-hub transfer for {client}. Confirm driver and helper rosters, seal numbers and trip tickets before release, and coordinate the gate-out window with the {hub} hub supervisor. Load plan reference {ref}.",
                "Trucks staged at the {hub} loading bay; seal numbers recorded and drivers briefed on the {hub2} drop sequence.",
                "All linehaul units dispatched and arrived at {hub2}; trip tickets and seal logs filed under {ref}."),
            new("Optimize delivery routes for {hub} metro drop points",
                "Re-sequence the delivery routes for {qty} drop points across the {hub} service area for {client} to cut idle time and avoid the coding-scheme windows. Publish the revised route sheets to assigned drivers and flag stops that need a smaller vehicle. Route plan {ref}.",
                "Draft routes generated; clustering stops by barangay and checking truck-ban hours for the {hub} corridor.",
                "Optimized route sheets released to drivers; projected travel time reduced and stops re-clustered under {ref}."),
            new("Allocate vans for {client} same-day deliveries in {hub}",
                "Assign {qty} delivery vans and drivers to cover {client}'s same-day orders in {hub}. Balance load by volume weight, confirm fuel cards are topped up, and keep one standby unit for priority rush orders. Allocation sheet {ref}.",
                "Vans assigned per volume weight; standby unit confirmed and fuel cards validated.",
                "Same-day van allocation executed; all assigned orders released on time per allocation sheet {ref}."),
            new("Schedule preventive maintenance for {hub} delivery fleet",
                "Schedule preventive maintenance for {qty} units of the {hub} delivery fleet that are due for PMS based on odometer readings. Stagger shop slots so daily dispatch capacity stays above the minimum, and update the fleet availability board. Maintenance batch {ref}.",
                "Shop slots booked with the accredited service center; first wave of units checked in for PMS.",
                "PMS completed for all scheduled units; availability board updated and job orders filed under {ref}."),
            new("Audit fuel consumption and trip tickets for {hub} fleet",
                "Reconcile fuel receipts against trip tickets and GPS mileage for the {hub} fleet covering the last dispatch cycle. Flag variances above tolerance per unit and prepare an exception summary for the fleet manager. Audit reference {ref}.",
                "Receipts matched for most units; investigating mileage variances on a few trucks.",
                "Fuel and trip-ticket audit finished; variance summary submitted with supporting receipts under {ref}."),
            new("Coordinate cross-dock transfer at {hub} hub for {client}",
                "Coordinate the cross-dock transfer of {qty} pallets for {client} at the {hub} hub, matching inbound arrivals to outbound trucks bound for {hub2}. Keep dwell time under the agreed window and record pallet counts at handover. Transfer reference {ref}.",
                "Inbound units arrived; pallets being matched to outbound trucks for {hub2}.",
                "Cross-dock transfer finished within the dwell window; pallet counts signed at handover under {ref}."),
            new("Arrange backhaul load from {hub2} to {hub}",
                "Arrange a backhaul load for returning trucks from {hub2} to {hub} to reduce empty kilometers. Confirm cargo readiness with {client}, verify weight against vehicle capacity, and issue the backhaul trip ticket. Backhaul reference {ref}.",
                "Backhaul cargo confirmed with the shipper; weight verified against truck capacity.",
                "Backhaul trip completed with full utilization; documents filed under {ref}."),
            new("Prepare weekend dispatch roster for {hub} hub",
                "Prepare the weekend dispatch roster for the {hub} hub covering drivers, helpers and standby units for {client}'s peak orders. Ensure rest-day compliance and post the roster on the dispatch board before Friday cut-off. Roster reference {ref}.",
                "Roster draft prepared; checking rest-day compliance and standby coverage.",
                "Weekend roster finalized and posted; all shifts acknowledged by drivers under {ref}."),
            new("Recover delayed shipments stuck at {hub} staging area",
                "Investigate and recover {qty} delayed shipments held at the {hub} staging area for {client}. Identify root cause per shipment, re-dispatch on the next available unit, and update consignees on the revised ETA. Recovery reference {ref}.",
                "Delayed shipments identified; most re-assigned to the next outbound truck.",
                "All delayed shipments recovered and delivered; root-cause notes logged under {ref}."),
            new("Validate GPS tracker coverage for {hub} trucks",
                "Validate that GPS trackers on the {hub} trucks are reporting correctly before the next dispatch cycle. List units with signal gaps, coordinate replacements with the provider, and confirm geofences for {hub2} drop zones. Tracker check reference {ref}.",
                "Tracker pings reviewed; a few units show intermittent signal and are queued for replacement.",
                "All trackers validated and geofences confirmed; replacement units installed under {ref}.")
        },

        [WorkStream.Encoding] = new TaskTemplate[]
        {
            new("Encode inbound waybills for {client} {hub} consolidation",
                "Encode {qty} inbound waybills for {client}'s consolidated shipment arriving at {hub}. Verify consignee details, declared weights and COD amounts against the physical documents, and resolve any duplicate waybill numbers before posting. Batch reference {ref}.",
                "Majority of waybills encoded; double-checking COD amounts on high-value parcels.",
                "All waybills encoded and posted; declared weights reconciled with the scale report under {ref}."),
            new("Prepare outbound cargo manifest for {hub} to {hub2} flight",
                "Prepare the outbound airline cargo manifest for {qty} pieces moving from {hub} to {hub2}. Match each airway bill to the booked flight, confirm chargeable weights, and submit the manifest to the airline counter before cut-off. Manifest reference {ref}.",
                "Manifest drafted; confirming chargeable weights with the airline counter.",
                "Cargo manifest submitted before cut-off and accepted by the airline under {ref}."),
            new("Reconcile proof-of-delivery records for {hub} routes",
                "Reconcile proof-of-delivery records for {qty} completed deliveries on the {hub} routes. Match signed PODs to waybills, flag missing signatures or photos, and update delivery statuses in the system. POD batch {ref}.",
                "PODs matched for most routes; following up on missing consignee signatures.",
                "POD reconciliation finished; all deliveries closed with matched signatures under {ref}."),
            new("Update shipment status board for {client} orders",
                "Update the shipment status board for {client}'s open orders across {hub} and {hub2}. Encode the most recent scan events, mark exceptions, and prepare a short status digest for the account coordinator. Status batch {ref}.",
                "Scan events encoded; preparing the exception list for the coordinator.",
                "Status board fully updated and digest sent to the coordinator under {ref}."),
            new("Encode return-to-sender parcels at {hub} warehouse",
                "Encode {qty} return-to-sender parcels received at the {hub} warehouse for {client}. Record the RTS reason per parcel, attach photos of packaging condition, and queue them for the next outbound return trip. RTS batch {ref}.",
                "RTS parcels logged; packaging photos being matched to each waybill.",
                "All RTS parcels encoded with reasons and photos; queued for return trip under {ref}."),
            new("Validate customs entry data for {client} import cargo",
                "Validate the encoded customs entry data for {client}'s import cargo arriving at {hub2} port. Cross-check HS codes, declared values and packing list quantities against the commercial invoice before filing with the broker. Entry reference {ref}.",
                "Packing list matched; two HS code lines flagged for broker confirmation.",
                "Customs entry data validated and endorsed to the broker without discrepancies under {ref}."),
            new("Sort and label parcels for {hub} last-mile batch",
                "Sort and label {qty} parcels for the {hub} last-mile batch by delivery zone. Print zone labels, verify parcel counts per cage, and encode the sorting summary for the dispatch team. Sorting batch {ref}.",
                "Parcels sorted into zone cages; label printing in progress.",
                "Sorting and labeling finished; cage counts encoded and handed to dispatch under {ref}."),
            new("Clean up duplicate consignee records for {client}",
                "Review and merge duplicate consignee records for {client} in the {hub} service area to prevent misrouted deliveries. Confirm addresses with the account coordinator and keep an audit list of merged records. Data cleanup reference {ref}.",
                "Duplicates identified; confirming correct addresses with the coordinator.",
                "Duplicate consignee records merged and audit list submitted under {ref}."),
            new("Encode daily inventory count at {hub} warehouse",
                "Encode the daily cycle count for {qty} bin locations at the {hub} warehouse for {client}. Flag variances against system stock, recount discrepancies, and submit the count sheet to the warehouse lead. Count reference {ref}.",
                "Count sheet partially encoded; recounting bins with variances.",
                "Cycle count encoded with variances resolved; sheet submitted under {ref}."),
            new("Prepare airway bill set for {client} Vismin shipment",
                "Prepare and encode the airway bill set for {client}'s Vismin shipment of {qty} pieces from {hub} to {hub2}. Confirm shipper and consignee details, special handling codes, and booking numbers with the airline. AWB batch {ref}.",
                "Airway bills drafted; confirming booking numbers with the airline.",
                "AWB set completed and handed to the forwarding counter under {ref}.")
        },

        [WorkStream.Courier] = new TaskTemplate[]
        {
            new("Deliver priority parcels for {client} in {hub}",
                "Deliver {qty} priority parcels for {client} within {hub}. Follow the assigned route sheet, collect signed proof of delivery with photo, and report any failed attempts with reason codes immediately. Delivery run {ref}.",
                "Route started; first set of priority parcels delivered with signed PODs.",
                "All priority parcels delivered; PODs and photos uploaded for run {ref}."),
            new("Pick up export cargo from {client} warehouse in {hub}",
                "Pick up {qty} cartons of export cargo from {client}'s warehouse in {hub} for airline forwarding to {hub2}. Verify carton counts and seals at pickup, obtain the shipper's release signature, and turn over cargo at the forwarding counter. Pickup reference {ref}.",
                "Arrived at shipper warehouse; carton count verified and release form signed.",
                "Export cargo picked up and turned over at the forwarding counter under {ref}."),
            new("Turn over air cargo to airline counter at {hub} terminal",
                "Turn over {qty} pieces of consolidated air cargo to the airline cargo counter at the {hub} terminal for the {hub2} flight. Secure acceptance stamps on the airway bills and confirm the loaded flight number. Turnover reference {ref}.",
                "Cargo queued at the airline counter; awaiting weight acceptance.",
                "Cargo accepted by the airline; stamped airway bills returned to the encoder under {ref}."),
            new("Claim inbound air cargo at {hub2} terminal for {client}",
                "Claim {qty} pieces of inbound air cargo for {client} at the {hub2} terminal. Present release documents, inspect packaging for damage, and transport the cargo to the {hub2} hub for last-mile sorting. Claim reference {ref}.",
                "Release documents presented; inspecting packaging before loading.",
                "Inbound cargo claimed without damage and delivered to the {hub2} hub under {ref}."),
            new("Facilitate port clearance for {client} container at {hub2}",
                "Facilitate port clearance for {client}'s container at the {hub2} port. Coordinate with the customs broker on release, secure the gate pass, and accompany the container to the bonded warehouse. Clearance reference {ref}.",
                "Broker filed the entry; waiting for release and gate pass issuance.",
                "Container cleared, gate pass secured and delivered to the bonded warehouse under {ref}."),
            new("Collect COD remittances from {hub} delivery runs",
                "Collect and turn over COD remittances from {qty} completed deliveries on the {hub} runs for {client}. Match collected amounts to waybills, prepare the remittance slip, and deposit before the bank cut-off. Remittance batch {ref}.",
                "Collections matched for most waybills; preparing remittance slip.",
                "COD remittances deposited before cut-off and slip submitted to accounting under {ref}."),
            new("Re-attempt failed deliveries in {hub} service area",
                "Re-attempt {qty} failed deliveries in the {hub} service area for {client}. Call consignees in advance to confirm availability, follow the revised route, and record outcomes with reason codes. Re-attempt run {ref}.",
                "Consignees contacted; revised route underway with confirmed time windows.",
                "Re-attempt run completed; successful deliveries closed and remaining parcels returned under {ref}."),
            new("Deliver documents pouch from {hub} to {hub2} branch",
                "Hand-carry the confidential documents pouch from the {hub} office to the {hub2} branch for {client}. Keep the pouch sealed, log handover times, and obtain the receiving officer's signature. Pouch reference {ref}.",
                "Pouch collected and sealed; en route to the {hub2} branch.",
                "Documents pouch delivered with signed acknowledgment under {ref}."),
            new("Inspect and photograph damaged parcels at {hub} hub",
                "Inspect {qty} parcels tagged as damaged at the {hub} hub for {client}. Photograph packaging and contents, record the damage type, and prepare the claim support file for the coordinator. Inspection reference {ref}.",
                "Parcels inspected; photos taken and damage types recorded.",
                "Damage inspection finished; photo set and claim file endorsed under {ref}."),
            new("Run inter-branch shuttle between {hub} and {hub2}",
                "Run the scheduled inter-branch shuttle between {hub} and {hub2} carrying {qty} transfer bags. Verify bag seals at both ends, log departure and arrival times, and report any delays to dispatch. Shuttle run {ref}.",
                "Shuttle departed {hub}; bag seals verified at loading.",
                "Shuttle run completed on schedule; seal log submitted under {ref}.")
        },

        [WorkStream.Billing] = new TaskTemplate[]
        {
            new("Prepare billing statement for {client} {hub} deliveries",
                "Prepare the billing statement for {client} covering {qty} completed deliveries from the {hub} hub. Apply contracted rates, surcharges and fuel adjustments, attach supporting PODs, and route for coordinator sign-off. Billing reference {ref}.",
                "Rates applied to most lines; verifying fuel adjustment and surcharge computations.",
                "Billing statement finalized with PODs attached and sent to the client under {ref}."),
            new("Follow up overdue collections from {client}",
                "Follow up overdue collections from {client} on invoices past the agreed credit term. Send statements of account, log commitments to pay, and escalate accounts beyond 60 days to the manager. Collection reference {ref}.",
                "Statements sent; client committed partial payment for the oldest invoices.",
                "Overdue invoices collected or scheduled with signed commitments under {ref}."),
            new("Liquidate trip cash advances for {hub} dispatch runs",
                "Liquidate cash advances issued for {qty} dispatch runs out of the {hub} hub. Match receipts for tolls, fuel and parking to trip tickets, compute refunds or reimbursements, and post the liquidation report. Liquidation reference {ref}.",
                "Receipts matched for most runs; computing refunds for unused advances.",
                "Trip advances fully liquidated and report posted under {ref}."),
            new("Reconcile COD remittances for {hub} courier runs",
                "Reconcile COD remittances deposited by couriers from the {hub} runs against delivered waybills for {client}. Identify short or late remittances and prepare the variance report for the coordinator. Reconciliation reference {ref}.",
                "Deposits matched for most couriers; investigating a few short remittances.",
                "COD reconciliation completed with variances settled under {ref}."),
            new("Review carrier invoices for {hub} to {hub2} airline cargo",
                "Review airline cargo carrier invoices for shipments from {hub} to {hub2}. Validate chargeable weights and rates against booking confirmations, dispute overcharges, and endorse approved invoices for payment. Invoice review {ref}.",
                "Rates validated on most invoices; preparing dispute notes for overcharged lines.",
                "Carrier invoices reviewed; disputes filed and approved invoices endorsed under {ref}."),
            new("Endorse signed invoices for {client} receiving copies",
                "Endorse signed receiving copies of invoices for {client} deliveries in {hub}. Verify signatures, dates and quantities against delivery receipts, and file the endorsement packet for collection. Endorsement batch {ref}.",
                "Receiving copies verified; a few copies need clearer signatures.",
                "Endorsement packet completed and filed for collection under {ref}."),
            new("Compute monthly freight accruals for {hub} hub",
                "Compute monthly freight accruals for unbilled deliveries from the {hub} hub. Pull completed waybills without invoices, apply contracted rates, and submit the accrual schedule to the manager. Accrual reference {ref}.",
                "Unbilled waybills pulled; applying contracted rates per client.",
                "Freight accrual schedule submitted with supporting waybill list under {ref}."),
            new("Process client refund for {client} damaged shipment",
                "Process the approved refund for {client} covering a damaged shipment from {hub}. Validate the claim file, compute the refundable amount per contract terms, and prepare the refund voucher for approval. Refund reference {ref}.",
                "Claim file validated; computing refundable amount per contract terms.",
                "Refund voucher prepared, approved and released under {ref}."),
            new("Prepare statement of account for {client}",
                "Prepare an updated statement of account for {client} covering open invoices across {hub} and {hub2}. Reflect payments received, apply credit memos, and send to the client's accounts payable team. SOA reference {ref}.",
                "Payments applied; reconciling credit memos before release.",
                "Statement of account sent to the client and acknowledged under {ref}."),
            new("Audit toll and parking expenses for {hub} linehaul",
                "Audit toll and parking expenses claimed for {hub} linehaul trips. Compare RFID statements with claimed receipts, flag duplicates, and post adjustments to the expense ledger. Expense audit {ref}.",
                "RFID statements pulled; comparing against submitted receipts.",
                "Toll and parking audit completed; adjustments posted under {ref}.")
        },

        [WorkStream.Coordination] = new TaskTemplate[]
        {
            new("Coordinate shipment schedule with {client} for {hub} deliveries",
                "Coordinate the weekly shipment schedule with {client} for deliveries out of {hub}. Confirm order volumes, receiving windows and special handling needs, then share the agreed schedule with dispatch and forwarding. Schedule reference {ref}.",
                "Volumes confirmed with the client; aligning receiving windows with dispatch capacity.",
                "Shipment schedule agreed and shared with dispatch and forwarding under {ref}."),
            new("Resolve SLA escalation for {client} late deliveries in {hub2}",
                "Resolve the SLA escalation raised by {client} on late deliveries in {hub2}. Gather tracking history, identify root causes with dispatch, and send the client a corrective action plan with recovery dates. Escalation reference {ref}.",
                "Tracking history gathered; root cause traced to a missed linehaul connection.",
                "Escalation closed with corrective action plan accepted by the client under {ref}."),
            new("Book airline cargo space for {client} {hub} to {hub2} shipment",
                "Book airline cargo space for {client}'s {qty}-piece shipment from {hub} to {hub2}. Compare carrier options, secure the booking within budget, and relay booking numbers to the forwarding team. Booking reference {ref}.",
                "Carrier quotes compared; holding space on the preferred flight.",
                "Cargo space booked and booking numbers relayed to forwarding under {ref}."),
            new("Handle client inquiry backlog for {hub} accounts",
                "Clear the backlog of {qty} client inquiries for {hub} accounts covering tracking requests, rate questions and delivery reschedules. Respond within the service standard and log each resolution. Inquiry batch {ref}.",
                "Most inquiries answered; reschedule requests forwarded to dispatch.",
                "Inquiry backlog cleared within the service standard under {ref}."),
            new("Onboard {client} delivery requirements for {hub2} rollout",
                "Onboard {client}'s delivery requirements for the new {hub2} rollout. Document receiving hours, packaging standards and contact persons, and brief the dispatch and forwarding teams. Onboarding reference {ref}.",
                "Requirements documented; scheduling the internal briefing.",
                "Client requirements onboarded and teams briefed under {ref}."),
            new("Arrange consignee reschedule for {client} bulk delivery",
                "Arrange a new delivery window for {client}'s bulk delivery of {qty} pallets to {hub}. Confirm the consignee's dock availability, update the dispatch plan, and notify the client of the confirmed slot. Reschedule reference {ref}.",
                "Consignee dock availability confirmed; updating the dispatch plan.",
                "Bulk delivery rescheduled and confirmed with consignee and client under {ref}."),
            new("Prepare weekly service report for {client}",
                "Prepare the weekly service report for {client} covering on-time delivery, exceptions and open claims across {hub} and {hub2}. Validate figures with dispatch and send the report before the client review call. Report reference {ref}.",
                "Figures pulled; validating exception counts with dispatch.",
                "Weekly service report sent ahead of the client review call under {ref}."),
            new("Coordinate damaged cargo claim for {client}",
                "Coordinate the damaged cargo claim filed by {client} for a shipment delivered in {hub2}. Collect inspection photos, PODs and packing lists, and submit the claim file to the insurer. Claim reference {ref}.",
                "Inspection photos and PODs collected; packing list pending from the client.",
                "Claim file completed and submitted to the insurer under {ref}."),
            new("Confirm peak season capacity plan with {client}",
                "Confirm the peak season capacity plan with {client} for {hub} and {hub2}. Align forecast volumes with truck and airline capacity, agree cut-off times, and circulate the signed plan. Capacity plan {ref}.",
                "Forecast volumes received; aligning with available truck capacity.",
                "Peak season capacity plan signed and circulated under {ref}."),
            new("Validate rate quotation for {client} {hub} to {hub2} lane",
                "Validate the rate quotation requested by {client} for the {hub} to {hub2} lane. Check linehaul, handling and airline cost components, confirm margin with the manager, and send the quotation. Quotation reference {ref}.",
                "Cost components gathered; checking margin with the manager.",
                "Rate quotation approved and sent to the client under {ref}.")
        }
    };

    // ------------------------------------------------------------------------------------------
    // Workflow text
    // ------------------------------------------------------------------------------------------

    public static readonly string[] ReviewRemarks =
    {
        "Reviewed and approved. Documents are complete and figures match the supporting records.",
        "Approved. Turnaround met the SLA and the handover notes were clear.",
        "Good work. All supporting files are attached and consistent with the system records.",
        "Approved after verification of the signed documents. No further action needed.",
        "Approved. Client confirmed receipt and there are no open exceptions.",
        "Verified against the dispatch log and approved for closing.",
        "Approved. Thanks for the clean documentation and timely updates."
    };

    public static readonly Dictionary<WorkStream, string[]> PushBackComments = new()
    {
        [WorkStream.Dispatch] = new[]
        {
            "Trip ticket for one unit is missing the gate-out time. Please complete it and resubmit.",
            "Seal numbers on the load plan do not match the seal log. Reconcile and update the record.",
            "Fuel receipt total does not match the trip ticket mileage. Please recheck the computation.",
            "Route sheet is missing the truck-ban window for the main corridor. Revise and resubmit."
        },
        [WorkStream.Encoding] = new[]
        {
            "Declared weight on several waybills does not match the scale report. Please correct and resubmit.",
            "Consignee signature is missing on a few PODs. Attach the signed copies before resubmitting.",
            "Manifest piece count does not match the airway bills. Recount and update the manifest.",
            "Duplicate waybill numbers found in the batch. Resolve the duplicates and resubmit."
        },
        [WorkStream.Courier] = new[]
        {
            "POD photo for one delivery is unreadable. Please upload a clear photo with the consignee signature.",
            "Failed attempts lack reason codes. Add the codes and resubmit the run report.",
            "Remittance slip amount is short versus the delivered COD waybills. Please reconcile.",
            "Turnover form is missing the airline acceptance stamp. Attach the stamped copy and resubmit."
        },
        [WorkStream.Billing] = new[]
        {
            "Invoice endorsement is incomplete: receiving copies for two deliveries are missing. Please attach them.",
            "Fuel surcharge was computed on the old rate. Apply the current rate and resubmit.",
            "Liquidation report has receipts without matching trip tickets. Please reconcile before resubmitting.",
            "Statement of account does not reflect the most recent payment. Update and resubmit."
        },
        [WorkStream.Coordination] = new[]
        {
            "Corrective action plan lacks committed recovery dates. Please add them and resubmit.",
            "Client schedule does not reflect the confirmed receiving window. Update and resubmit.",
            "Claim file is missing the signed packing list. Attach it before resubmitting.",
            "Booking confirmation is missing the flight number. Please complete the details."
        }
    };

    public static readonly string[] HoldReasons =
    {
        "Port congestion at the destination terminal; vessel berthing delayed.",
        "Consignee requested to reschedule the delivery window.",
        "PAGASA weather advisory suspended sea and air cargo movements.",
        "Awaiting client confirmation of revised order quantities.",
        "Truck under repair; replacement unit not yet available.",
        "Pending customs broker release of import documents.",
        "Client placed the account on credit hold pending payment.",
        "Airline embargo on the route due to aircraft swap."
    };

    public static readonly string[] CancellationReasons =
    {
        "Client cancelled the booking.",
        "Consolidated into a batch manifest under another task.",
        "Order withdrawn by the shipper before pickup.",
        "Delivery merged with the next scheduled route.",
        "Duplicate request already handled by another task.",
        "Client switched to self-pickup at the hub."
    };

    // ------------------------------------------------------------------------------------------
    // Conversations (creator <-> assignee)
    // ------------------------------------------------------------------------------------------

    public static readonly string[] CreatorKickoff =
    {
        "Hi, assigning this to you. Please prioritize it today and let me know if you see any blockers.",
        "Good morning. This one is for {client}. Kindly confirm once you have started.",
        "Please handle this run. The client expects updates before the cut-off, so keep me posted.",
        "Handing this over to you. Reference is {ref}; details are in the description.",
        "Please take this on. Coordinate with the {hub} hub supervisor if you need extra hands."
    };

    public static readonly Dictionary<WorkStream, string[]> AssigneeAck = new()
    {
        [WorkStream.Dispatch] = new[]
        {
            "Noted. Checking truck availability at {hub} now; which loading dock should I use?",
            "Received. Drivers are on standby; I will confirm the gate-out time shortly.",
            "Copy. One unit is still in PMS, can I use the standby truck instead?"
        },
        [WorkStream.Encoding] = new[]
        {
            "Noted. I have the documents; some waybills have unclear consignee addresses, should I hold them?",
            "Received. Starting with the high-value parcels first. Is the cut-off still 5 PM?",
            "Copy. The scale report is not yet uploaded, I will follow up with the warehouse."
        },
        [WorkStream.Courier] = new[]
        {
            "Noted. Heading to {hub} now. Is the consignee window still morning only?",
            "Received. I will collect the PODs with photos. Any special handling for fragile items?",
            "Copy. Traffic is heavy on the main road, I will take the alternate route."
        },
        [WorkStream.Billing] = new[]
        {
            "Noted. Pulling the supporting PODs now. Should I use the updated fuel surcharge rate?",
            "Received. A few receipts are missing; I will request them from the drivers.",
            "Copy. Will prepare the computation and send it for your review."
        },
        [WorkStream.Coordination] = new[]
        {
            "Noted. I will call the client this morning to confirm volumes.",
            "Received. Gathering the tracking history and will align with dispatch.",
            "Copy. Do we have a preferred carrier for this lane?"
        }
    };

    public static readonly string[] CreatorInstruction =
    {
        "Yes, go ahead. Use dock 3 and coordinate with the hub supervisor.",
        "Please proceed. Flag anything that does not match the documents instead of guessing.",
        "Confirmed. Cut-off is still 5 PM; send me the summary once done.",
        "Go with the standby option. Log the change in the remarks.",
        "Yes, use the updated rate. The client was informed last week.",
        "Hold those items and send me the list; I will confirm with the client."
    };

    public static readonly string[] AssigneeProgress =
    {
        "Update: around half done. No issues so far.",
        "Progress update: main batch is done, finishing the remaining items now.",
        "Halfway through. Two items need clarification; I will send the list in a bit.",
        "On track. Will post the next update before end of shift."
    };

    public static readonly string[] AssigneeSubmitted =
    {
        "Done on my end. I have attached the supporting documents and marked it for review.",
        "Completed. Please review when you can; all files are uploaded.",
        "Finished. Submitted for your review with the signed copies attached.",
        "All items closed. Marked as done, pending your review."
    };

    public static readonly string[] CreatorApproval =
    {
        "Reviewed and approved. Thank you!",
        "Checked everything, looks good. Approved.",
        "Great work. Closing this one now.",
        "Verified with the client. Approved, thanks for the quick turnaround."
    };

    public static readonly string[] AssigneeReworkAck =
    {
        "Understood. I will correct it and resubmit by end of day.",
        "Noted, my mistake. Fixing it now; revised copy within two hours.",
        "Copy. I will coordinate with the hub and resubmit tomorrow morning.",
        "Acknowledged. Will update the record and attach the corrected file."
    };

    public static readonly string[] CreatorHoldNote =
    {
        "Putting this on hold for now. Reason: {reason} I will update you once we can resume.",
        "Please pause this. {reason} Keep the documents ready.",
        "We need to hold this task. {reason}"
    };

    public static readonly string[] AssigneeHoldAck =
    {
        "Noted. I will keep everything staged and wait for your go signal.",
        "Understood. Documents are ready whenever we resume.",
        "Copy. I will re-check availability once the hold is lifted."
    };

    public static readonly string[] CreatorCancelNote =
    {
        "Cancelling this task. Reason: {reason} No further action needed, thank you.",
        "Please stop work on this. {reason}"
    };

    public static readonly string[] AssigneeReady =
    {
        "Noted. I will start on this as scheduled.",
        "Received. I have blocked time for this on the scheduled date.",
        "Copy. Will prepare the documents ahead of time."
    };

    // ------------------------------------------------------------------------------------------
    // Recommendations (criteria-driven, see RecommendationCategory)
    // ------------------------------------------------------------------------------------------

    public static readonly Dictionary<RecommendationCategory, string[]> RecommendationNotes = new()
    {
        [RecommendationCategory.Timeliness] = new[]
        {
            "Finished ahead of the SLA deadline for {client}, giving the {hub} hub extra buffer before cut-off.",
            "Consistently beat the cut-off time on this run; the client received everything earlier than committed.",
            "Closed the task well within the agreed turnaround despite heavy volume at {hub}.",
            "Met the deadline with time to spare and kept the downstream schedule on track."
        },
        [RecommendationCategory.WorkQuality] = new[]
        {
            "Zero rework needed. Documents and attachments were complete and matched the system records exactly.",
            "Clean, accurate output: figures reconciled on the first submission with no corrections.",
            "Attachments were complete and well organized, making review and client endorsement fast.",
            "No discrepancies found during review; a reliable reference for similar {hub} tasks."
        },
        [RecommendationCategory.Communication] = new[]
        {
            "Gave proactive status updates throughout and raised issues early, which avoided delays.",
            "Clear and timely coordination in the task thread; questions were specific and well documented.",
            "Escalated the {hub} hub issue promptly and kept everyone informed until resolved.",
            "Kept the client-facing team updated at every step, reducing follow-up calls."
        },
        [RecommendationCategory.Other] = new[]
        {
            "Showed initiative by supporting the {hub2} hub during a capacity crunch.",
            "Handled a difficult client situation for {client} calmly and professionally.",
            "Took ownership of an urgent recovery run and adapted quickly to route changes.",
            "Flexible and dependable under pressure; volunteered to cover an extra run."
        }
    };

    // ------------------------------------------------------------------------------------------
    // Attachments
    // ------------------------------------------------------------------------------------------

    public static readonly Dictionary<WorkStream, AttachmentSpec[]> Attachments = new()
    {
        [WorkStream.Dispatch] = new AttachmentSpec[]
        {
            new("Dispatch_Schedule", ".xlsx", "Dispatch schedule and truck allocation"),
            new("Trip_Ticket_Summary", ".pdf", "Signed trip ticket summary"),
            new("Route_Plan", ".xlsx", "Optimized route plan"),
            new("Vehicle_Inspection", ".png", "Pre-trip vehicle inspection photo"),
            new("Fleet_SOP_Checklist", ".docx", "Fleet dispatch SOP checklist")
        },
        [WorkStream.Encoding] = new AttachmentSpec[]
        {
            new("Waybill_Manifest", ".pdf", "Waybill manifest"),
            new("Encoding_Batch", ".xlsx", "Encoded waybill batch"),
            new("Cargo_Manifest", ".pdf", "Airline cargo manifest"),
            new("Sorting_Summary", ".xlsx", "Parcel sorting summary"),
            new("Encoding_SOP", ".docx", "Waybill encoding SOP checklist")
        },
        [WorkStream.Courier] = new AttachmentSpec[]
        {
            new("POD_Photo", ".png", "Proof of delivery photo"),
            new("Delivery_Run_Report", ".pdf", "Delivery run report"),
            new("Cargo_Turnover_Form", ".pdf", "Airline cargo turnover form"),
            new("Damage_Inspection", ".png", "Parcel damage inspection photo"),
            new("Remittance_Slip", ".pdf", "COD remittance slip")
        },
        [WorkStream.Billing] = new AttachmentSpec[]
        {
            new("Billing_Statement", ".xlsx", "Client billing statement"),
            new("Statement_of_Account", ".pdf", "Statement of account"),
            new("Liquidation_Report", ".xlsx", "Cash advance liquidation report"),
            new("Invoice_Endorsement", ".pdf", "Signed invoice endorsement packet"),
            new("Collection_Log", ".docx", "Collection follow-up log")
        },
        [WorkStream.Coordination] = new AttachmentSpec[]
        {
            new("Shipment_Schedule", ".xlsx", "Agreed client shipment schedule"),
            new("Corrective_Action_Plan", ".docx", "Corrective action plan"),
            new("Booking_Confirmation", ".pdf", "Carrier booking confirmation"),
            new("Service_Report", ".pdf", "Weekly client service report"),
            new("Client_Requirements", ".docx", "Client delivery requirements")
        }
    };

    /// <summary>Attachments assignees post in comment threads (photos and signed copies).</summary>
    public static readonly AttachmentSpec[] CommentAttachments =
    {
        new("POD_Signed_Copy", ".pdf", "Signed POD copy"),
        new("Hub_Photo", ".png", "Hub staging photo"),
        new("Updated_Tally", ".xlsx", "Updated tally sheet"),
        new("Revised_Document", ".docx", "Revised document"),
        new("Receipt_Scan", ".pdf", "Scanned receipts")
    };
}

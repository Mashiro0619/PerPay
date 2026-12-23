
export type ClientOptions = {
    baseUrl: `${string}://${string}` | (string & {});
};
export type Webhooks = ReceiveWebhookWebhookRequest;
export type NativeResourceId = string;
export type NativeSiteId = string;
export type NativeMerchantOrderNumber = string;
export type NativeSignatureTime = string;
export type NativeTimeMs = number;
export type NativeRequestedAmount = number;
export type NativeAmount = number;
export type NativeMerchantUrl = string;
export type NativeMetadata = {
    [key: string]: string;
};
export type NativeCreateOrder = {
    merchant_order_no: NativeMerchantOrderNumber;
    idempotency_key: string;
    amount_cents: NativeRequestedAmount;
    product_name: string;
    note?: string | null;
    notify_url?: NativeMerchantUrl;
    return_url?: NativeMerchantUrl;
    channel?: 'alipay';
    expires_in_seconds?: number;
    metadata?: NativeMetadata;
};
export type NativeSystemStatus = {
    site_id: NativeSiteId;
    client_id: NativeSiteId;
    status: string;
    code?: string | null;
    accepting_orders: boolean;
    notifications_enabled: boolean;
    order_ttl_seconds: number;
    channels: Array<string>;
};
export type NativeCheckout = unknown & {
    status: string;
    expires_at_ms: NativeTimeMs;
    closed_at_ms: NativeTimeMs | null;
    checkout_url: string | null;
};
export type NativeOrderFacts = unknown & {
    site_id: NativeSiteId;
    order_id: NativeResourceId;
    merchant_order_no: NativeMerchantOrderNumber;
    currency: 'CNY';
    payment_channel: string;
    requested_amount_cents: NativeRequestedAmount;
    payable_amount_cents: NativeAmount;
    received_amount_cents: NativeAmount | null;
    payment_status: string;
    order_version: number;
};
export type NativeOrderSummary = NativeOrderFacts & {
    created_at_ms: NativeTimeMs;
};
export type NativePaymentSnapshot = NativeOrderFacts & {
    product_name: string;
    note: string | null;
    payment_basis: string;
    refund_status: string;
    confirmed_by_operation_id: NativeResourceId | null;
    paid_at_ms: NativeTimeMs | null;
    paid_at_precision_ms: 1 | 10 | 100 | 1000 | null;
    alipay_order_no: string | null;
    metadata: NativeMetadata;
} & unknown;
export type NativeOrder = NativePaymentSnapshot & {
    created_at_ms: NativeTimeMs;
    updated_at_ms: NativeTimeMs;
    checkout: NativeCheckout;
};
export type NativeEventHeader = {
    schema: 'perpay:event:v2';
    site_id: NativeSiteId;
    event_id: NativeResourceId;
    occurred_at_ms: NativeTimeMs;
};
export type NativePaymentEvent = NativeEventHeader & NativePaymentSnapshot & {
    financial_operation_id: NativeResourceId;
};
export type NativeConfirmation = NativePaymentEvent & {
    event_type: 'PAYMENT_CONFIRMED';
    payment_status?: 'CONFIRMED';
    confirmed_by_operation_id?: NativeResourceId;
    received_amount_cents?: NativeAmount;
};
export type NativeDispute = NativePaymentEvent & {
    event_type: 'PAYMENT_DISPUTED';
    payment_status?: 'DISPUTED';
    confirmed_by_operation_id?: null;
    reverses_operation_id: NativeResourceId;
    reason: string;
};
export type NativeTestNotification = NativeEventHeader & {
    event_type: 'WEBHOOK_TEST';
};
export type NativeEvent = NativeConfirmation | NativeDispute;
export type NativeWebhookBody = NativeEvent | NativeTestNotification;
export type NativeAcknowledgement = {
    ack: true;
};
export type NativeSystemStatusResult = {
    data: NativeSystemStatus;
};
export type NativeOrderResult = {
    data: NativeOrder;
};
export type NativeEventResult = {
    data: NativeEvent;
};
export type NativeCursor = string;
export type NativeOrdersPage = {
    data: Array<NativeOrderSummary>;
    page: {
        has_more: boolean;
        next_cursor: NativeCursor | null;
    };
};
export type NativeEventsPage = {
    data: Array<NativeEvent>;
    page: {
        has_more: boolean;
        next_cursor: NativeCursor;
    };
};
export type NativeFailure = {
    request_id: string;
    error: {
        code: string;
        retryable: boolean;
        hint: string;
        fields?: {
            [key: string]: string;
        };
    };
};
export type AuditJsonValue = string | number | boolean | null | Array<AuditJsonValue> | {
    [key: string]: AuditJsonValue;
};
export type AuditChange = {
    field: string;
    kind: 'value' | 'redacted_change';
    before?: AuditJsonValue;
    after?: AuditJsonValue;
    configured_before?: boolean;
    configured_after?: boolean;
};
export type AuditEventItem = {
    source: 'core' | 'activity';
    event_id: string;
    sequence: number;
    occurred_at: string;
    first_occurred_at: string;
    last_occurred_at: string;
    category: 'identity' | 'configuration' | 'orders' | 'reconciliation' | 'notifications' | 'requests' | 'background' | 'maintenance' | 'audit' | 'other';
    action: string;
    outcome: 'SUCCESS' | 'FAILURE';
    actor_type: 'SYSTEM' | 'ANONYMOUS' | 'ADMIN' | 'API_CLIENT';
    actor_id: string | null;
    subject_type: string | null;
    subject_id: string | null;
    request_id: string | null;
    activity_id: string | null;
    site_id: string | null;
    site_name: string | null;
    source_address: string | null;
    user_agent: string | null;
    context_recorded: boolean;
    source_type: 'CORE' | 'HTTP' | 'BACKGROUND' | 'MAINTENANCE' | 'INTERNAL';
    event_count: number;
    is_aggregate: boolean;
    duration_ms: number | null;
    http_method: string | null;
    route: string | null;
    http_status: number | null;
};
export type AuditRelatedEvent = {
    source: 'core' | 'activity';
    event_id: string;
    action: string;
    occurred_at: string;
    outcome: 'SUCCESS' | 'FAILURE';
};
export type AuditEventDetail = {
    source: 'core' | 'activity';
    event_id: string;
    sequence: number;
    occurred_at: string;
    first_occurred_at: string;
    last_occurred_at: string;
    category: 'identity' | 'configuration' | 'orders' | 'reconciliation' | 'notifications' | 'requests' | 'background' | 'maintenance' | 'audit' | 'other';
    action: string;
    outcome: 'SUCCESS' | 'FAILURE';
    actor_type: 'SYSTEM' | 'ANONYMOUS' | 'ADMIN' | 'API_CLIENT';
    actor_id: string | null;
    subject_type: string | null;
    subject_id: string | null;
    request_id: string | null;
    activity_id: string | null;
    site_id: string | null;
    site_name: string | null;
    source_address: string | null;
    user_agent: string | null;
    context_recorded: boolean;
    source_type: 'CORE' | 'HTTP' | 'BACKGROUND' | 'MAINTENANCE' | 'INTERNAL';
    event_count: number;
    is_aggregate: boolean;
    duration_ms: number | null;
    http_method: string | null;
    route: string | null;
    http_status: number | null;
    details: {
        [key: string]: AuditJsonValue;
    };
    changes: Array<AuditChange>;
    context_fingerprint: string | null;
    related_events: Array<AuditRelatedEvent>;
    related_activity_available: boolean | null;
};
export type AuditEventPage = {
    data: Array<AuditEventItem>;
    page: {
        next_cursor: string | null;
        snapshot_at: string;
    };
};
export type AuditEventEnvelope = {
    data: AuditEventDetail;
};
export type AuditCaptureState = {
    state: 'healthy' | 'degraded' | 'unavailable';
    buffered_events: number;
    dropped_events: number;
    last_dropped_at?: string | null;
    write_failures: number;
    last_flush_at: string | null;
    last_error_code: string | null;
};
export type AuditMetadata = {
    actions: Array<{
        action: string;
        category: 'identity' | 'configuration' | 'orders' | 'reconciliation' | 'notifications' | 'requests' | 'background' | 'maintenance' | 'audit' | 'other';
    }>;
    sites: Array<{
        site_id: string;
        site_name: string | null;
        deleted: boolean;
    }>;
    capture: AuditCaptureState;
    retention: {
        activity_days: 30;
        core: 'indefinite';
    };
};
export type AuditMetadataEnvelope = {
    data: AuditMetadata;
};
export type AuditExportInput = {
    source?: 'core' | 'activity';
    category?: 'identity' | 'configuration' | 'orders' | 'reconciliation' | 'notifications' | 'requests' | 'background' | 'maintenance' | 'audit' | 'other';
    action?: string;
    outcome?: 'SUCCESS' | 'FAILURE';
    actor_type?: 'SYSTEM' | 'ANONYMOUS' | 'ADMIN' | 'API_CLIENT';
    site_id?: string;
    source_address?: string;
    created_from: string;
    created_to: string;
    q?: string;
    deduplicate_http?: boolean;
};
export type SiteCollection = {
    mode: 'FIXED' | 'RANDOM' | 'WEIGHTED';
    accounts: Array<{
        account_id: string;
        weight?: number;
    }>;
};
export type AlipayAccountCheck = {
    ok: boolean;
    checked_at: string;
    message: string;
};
export type AlipayFixedAmountCode = {
    amount_cents: number;
    code_payload: string;
};
export type AlipayAccount = {
    id: string;
    revision: number;
    name: string;
    enabled: boolean;
    code_payload: string | null;
    fixed_amount_codes: Array<AlipayFixedAmountCode>;
    environment: 'PRODUCTION' | 'SANDBOX';
    app_id: string | null;
    platform_public_key: string | null;
    provider_account_key: string | null;
    configured: boolean;
    application_public_key: string | null;
    application_key_fingerprint: string | null;
    pending_application_key: null | {
        change_id: string;
        public_key: string;
        fingerprint: string;
        app_id: string;
        environment: 'PRODUCTION' | 'SANDBOX';
        created_at: string;
    };
    sites: Array<{
        client_id: string;
        name: string;
    }>;
    deletable: boolean;
    last_check: null | AlipayAccountCheck;
    created_at: string;
    updated_at: string;
    health?: {
        state: string;
        last_success_at: string | null;
        last_error_code: string | null;
        collection_ready: boolean;
    };
    manual_scan?: LedgerManualScanStatus;
};
export type AlipayAccountInput = {
    operation_id?: string;
    name: string;
    enabled?: boolean;
    code_payload?: string | null;
    fixed_amount_codes?: Array<AlipayFixedAmountCode>;
    environment?: 'PRODUCTION';
    app_id?: string | null;
    platform_public_key?: string | null;
    private_key?: string;
};
export type UpdateAlipayAccountRequest = {
    name: string;
    enabled: boolean;
    code_payload: string | null;
    environment?: 'PRODUCTION';
    app_id: string | null;
    platform_public_key?: string | null;
    private_key?: string;
    fixed_amount_codes?: Array<AlipayFixedAmountCode>;
    revision: number;
};
export type AlipayAccountEnvelope = {
    data: AlipayAccount;
};
export type AlipayAccountListEnvelope = {
    data: Array<AlipayAccount>;
};
export type AlipayAccountCheckEnvelope = {
    data: AlipayAccountCheck;
};
export type ManualSettlementPageInfo = {
    next_cursor: string | null;
};
export type ManualSettlementRecommendation = {
    amount_match: boolean;
    time_window_overlap: boolean;
    time_distance_milliseconds: number;
    order_version: number;
    order_payment_status: 'UNPAID' | 'DISPUTED';
    ledger_match_count: number;
    previous_refund_order_ids?: Array<string>;
};
export type ManualSettlementOrderCandidate = {
    order: ReconciliationOrder;
    recommendation: ManualSettlementRecommendation | null;
};
export type ManualSettlementLedgerCandidate = {
    ledger_entry: ReconciliationLedgerEntry;
    recommendation: ManualSettlementRecommendation | null;
};
export type Health = {
    status: 'healthy' | 'unhealthy';
    version: string;
    uptime_seconds: number;
    database: DatabaseHealth;
};
export type Readiness = {
    status: 'ready' | 'degraded' | 'not_ready';
    code: 'system_not_ready' | 'system_not_configured' | 'reconciliation_not_ready' | null;
};
export type DatabaseHealth = {
    ok: boolean;
    result: string;
};
export type SystemStatusEnvelope = {
    data: SystemStatus;
};
export type SystemStatus = {
    public_origin?: string;
    status: 'ready' | 'degraded' | 'not_ready';
    version: string;
    instance_id: string;
    initialized: boolean;
    configured: boolean;
    settings_revision: number | null;
    payment_revision: number;
    provider_account_key: string | null;
    database: DatabaseHealth;
    ledger: LedgerHealth;
    reconciliation: ReconciliationHealth;
    webhook: WebhookHealth;
    backup_policy?: BackupSettings;
    backup: BackupHealth;
    work_items: AdminWorkItemSummary;
    alipay_accounts?: Array<AlipayAccount>;
};
export type AdminWorkItemSummary = {
    total: number;
    financial_exceptions: number;
    ledger_conflicts: number;
    notification_failures: number;
} | null;
export type SystemAnalyticsEnvelope = {
    data: SystemAnalytics;
};
export type SystemAnalytics = {
    orders: {
        created: number;
        unpaid: number;
        confirmed: number;
        disputed: number;
        ever_confirmed: number;
        current_received_amount_cents: number;
    };
    confirmations: {
        count: number;
        amount_cents: number;
    };
    notifications: {
        acknowledged: number;
        failed: number;
        pending: number;
    };
    pending: {
        orders: number;
        notifications: number;
    };
    daily: Array<{
        date: string;
        orders_created: number;
        confirmations: number;
        confirmed_amount_cents: number;
        notifications_acknowledged: number;
        notifications_failed: number;
    }>;
};
export type AdminOperationRequest = {
    operation_id: ResourceId;
};
export type IgnoreAllWorkItemsRequest = {
    api_client_id?: string;
    api_client_ids?: Array<string>;
    operation_id: ResourceId;
    type: AdminWorkItemTypeFilter;
    resource_id?: ResourceId;
    q?: string;
};
export type IgnoreAllWorkItemsEnvelope = {
    data: {
        api_client_id?: string;
        api_client_ids?: Array<string>;
        operation_id: ResourceId;
        type: AdminWorkItemTypeFilter;
        ignored_count: number;
        resource_id?: ResourceId;
        q?: string;
    };
};
export type WorkItemTarget = {
    type: 'FINANCIAL_EXCEPTION' | 'LEDGER_CONFLICT' | 'NOTIFICATION_FAILURE';
    resource_id: ResourceId;
};
export type IgnoreSelectedWorkItemsRequest = {
    api_client_id?: string;
    api_client_ids?: Array<string>;
    operation_id: ResourceId;
    items: Array<WorkItemTarget>;
};
export type IgnoreSelectedWorkItemsEnvelope = {
    data: {
        api_client_id?: string;
        api_client_ids?: Array<string>;
        operation_id: ResourceId;
        type: 'ALL';
        ignored_count: number;
        items: Array<WorkItemTarget>;
    };
};
export type RestoreWorkItemEnvelope = {
    data: {
        operation_id: ResourceId;
        type: 'FINANCIAL_EXCEPTION' | 'LEDGER_CONFLICT' | 'NOTIFICATION_FAILURE';
        resource_id: ResourceId;
        restored: boolean;
    };
};
export type AdminRefundMark = {
    marked: boolean;
    version: number;
    note: string | null;
    updated_at: string | null;
    updated_by: string | null;
};
export type AdminRefundMarkEvent = AdminRefundMark & {
    operation_id: ResourceId;
};
export type AdminRefundMarkRequest = {
    operation_id: ResourceId;
    version: number;
    order_version: number;
    payment_match_id: ResourceId;
    marked: boolean;
    note?: string;
};
export type AdminRefundMarkEnvelope = {
    data: {
        operation_id: ResourceId;
        refund_mark: AdminRefundMark;
    };
};
export type AdminCloseOrderRequest = {
    operation_id: ResourceId;
    reason?: string;
};
export type AdminCloseOrderEnvelope = {
    data: {
        order: AdminOrderDetail;
        replayed: boolean;
    };
};
export type AdminWorkItemTypeFilter = 'ALL' | 'FINANCIAL_EXCEPTION' | 'LEDGER_CONFLICT' | 'NOTIFICATION_FAILURE';
export type AdminWorkItemPageEnvelope = {
    data: Array<AdminWorkItem>;
    page: {
        next_cursor: string | null;
    };
};
export type AdminWorkItem = ({
    type: 'FINANCIAL_EXCEPTION';
} & AdminFinancialExceptionWorkItem) | ({
    type: 'LEDGER_CONFLICT';
} & AdminLedgerConflictWorkItem) | ({
    type: 'NOTIFICATION_FAILURE';
} & AdminNotificationFailureWorkItem);
export type AdminWorkItemBase = {
    type: 'FINANCIAL_EXCEPTION' | 'LEDGER_CONFLICT' | 'NOTIFICATION_FAILURE';
    resource_id: ResourceId;
    provider_account_key: string;
    order_id: ResourceId | null;
    order_summary?: OrderIdentitySummary | null;
    ledger_entry_id: ResourceId | null;
    created_at: string;
    actionable_at: string;
    ignored_at: string | null;
    ignored_by: string | null;
    ended: boolean;
    detail_url: string;
};
export type AdminFinancialExceptionWorkItem = AdminWorkItemBase & {
    type?: 'FINANCIAL_EXCEPTION';
    status: 'OPEN' | 'RESOLVED';
    exception_type: 'UNMATCHED_CREDIT' | 'UNMATCHED_DEBIT' | 'AMBIGUOUS_MATCH' | 'CHECKOUT_ENDED_PAYMENT' | 'DUPLICATE_PAYMENT' | 'AMOUNT_MISMATCH' | 'UNLINKED_REFUND' | 'RECONCILIATION_CONFLICT';
    candidate_id: ResourceId | null;
};
export type AdminLedgerConflictWorkItem = AdminWorkItemBase & {
    type?: 'LEDGER_CONFLICT';
    status: 'OPEN' | 'RESOLVED' | 'IGNORED';
    conflict_type: LedgerConflictType;
    external_event_id: string | null;
};
export type AdminNotificationFailureWorkItem = AdminWorkItemBase & {
    type?: 'NOTIFICATION_FAILURE';
    status: 'PENDING' | 'LEASED' | 'RETRY_WAIT' | 'ACKNOWLEDGED' | 'DEAD_LETTER';
    event_type: string;
    attempt_count: number;
    next_attempt_at: string | null;
    last_error_code: string | null;
    dead_lettered_at: string | null;
    updated_at: string;
};
export type LedgerConflictSummary = {
    provider_account_key: string | null;
    open: number;
    resolved: number;
    ignored: number;
    total: number;
    by_type: Array<LedgerConflictTypeSummary>;
} | null;
export type LedgerConflictTypeSummary = {
    conflict_type: LedgerConflictType;
    open: number;
    resolved: number;
    ignored: number;
    total: number;
};
export type FinancialExceptionSummary = {
    provider_account_key: string | null;
    open: number;
    resolved: number;
    total: number;
} | null;
export type LedgerHealth = {
    manual_scan?: LedgerManualScanStatus;
    diagnostics?: LedgerDiagnostics;
    enabled: boolean;
    state: 'idle' | 'running' | 'healthy' | 'catching_up' | 'degraded' | 'stopped';
    in_flight: boolean;
    last_attempt_at: number | null;
    last_success_at: number | null;
    last_error_code: string | null;
    consecutive_failures: number;
    collection_ready: boolean;
    last_success_age_milliseconds: number | null;
    maximum_success_age_milliseconds: number | null;
    conflicts: LedgerConflictSummary;
};
export type LedgerManualScanEnvelope = {
    data: LedgerManualScanRequest;
};
export type LedgerManualScanRequest = {
    id: string;
    state: 'WAITING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
    requested_at: string;
    started_at: string | null;
    finished_at: string | null;
    next_attempt_at: string | null;
    outcome: 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'SKIPPED' | null;
    error_code: string | null;
    ingest_run_id: string | null;
};
export type LedgerManualScanStatus = {
    available: boolean;
    unavailable_reason: 'not_configured' | 'transitioning' | 'stopped' | 'storage_unavailable' | 'database_unavailable' | 'demo_read_only' | null;
    request: LedgerManualScanRequest | null;
};
export type LedgerDiagnostics = {
    available: boolean;
    consecutive_failures: number | null;
    in_flight: boolean;
    next_retry_at: string | null;
    latest_failure: LedgerFailureDiagnostic | null;
};
export type LedgerFailureDiagnostic = {
    ingest_run_id: string;
    ingest_segment_id: string | null;
    scan_kind: 'NORMAL' | 'COMPENSATION_10M' | 'COMPENSATION_1H' | 'COMPENSATION_1D';
    window_start: string;
    window_end: string;
    error_code: string;
    reason: string;
    occurred_at: string;
};
export type ReconciliationHealth = {
    enabled: boolean;
    state: 'idle' | 'running' | 'healthy' | 'degraded' | 'stopped';
    in_flight: boolean;
    last_attempt_at: number | null;
    last_success_at: number | null;
    last_error_code: string | null;
    consecutive_failures: number;
    pending_orders: number;
    unpaid_orders?: number;
    continuation_pending: boolean;
    confirmation_ready: boolean;
    last_success_age_milliseconds: number | null;
    maximum_success_age_milliseconds: number | null;
    exceptions: FinancialExceptionSummary;
};
export type WebhookHealth = {
    enabled: boolean;
    state: 'idle' | 'running' | 'healthy' | 'degraded' | 'stopped';
    in_flight: boolean;
    last_attempt_at: number | null;
    last_success_at: number | null;
    last_error_code: string | null;
    consecutive_failures: number;
    pending_deliveries: number;
    queued_deliveries?: number;
    leased_deliveries?: number;
    retry_wait_deliveries?: number;
    dead_letters: number;
};
export type MaintenanceHealth = {
    status: 'maintenance' | 'maintenance_failed';
    operation: 'RESTORE';
};
export type MaintenanceKind = 'BACKUP' | 'RESTORE' | 'DELETE_BACKUP';
export type MaintenanceRequest = {
    operation_id: string;
    kind: 'BACKUP';
} | {
    operation_id: string;
    kind: 'RESTORE';
    name: string;
    expected_sha256: Sha256Fingerprint;
} | {
    operation_id: string;
    kind: 'DELETE_BACKUP';
    name: string;
    expected_sha256: Sha256Fingerprint;
};
export type MaintenanceResult = {
    backup_name?: string;
    safety_backup_name?: string;
    requires_login?: boolean;
};
export type MaintenanceJob = {
    id: string;
    kind: MaintenanceKind;
    status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
    stage: string;
    message: string;
    started_at: number;
    finished_at: number | null;
    error: string | null;
    result: MaintenanceResult | null;
};
export type MaintenanceState = {
    active: MaintenanceJob | null;
    latest: MaintenanceJob | null;
};
export type MaintenanceJobEnvelope = {
    data: MaintenanceJob;
};
export type MaintenanceStateEnvelope = {
    data: MaintenanceState;
};
export type BackupFile = {
    schema_version?: number | null;
    restore_status?: 'candidate' | 'incompatible' | 'foreign_instance' | 'uninitialized' | 'unreadable';
    name: string;
    created_at: string;
    size_bytes: number | null;
    sha256: string | null;
    safety_backup: boolean;
};
export type BackupFileListEnvelope = {
    data: {
        items: Array<BackupFile>;
    };
};
export type BackupHealth = {
    enabled: boolean;
    ok: boolean;
    status: 'disabled' | 'healthy' | 'unhealthy' | 'unavailable';
    source_status?: 'ready' | 'missing' | 'empty' | 'uninitialized' | 'unreadable' | 'uninitialized_backup' | 'first_backup_overdue';
    last_attempt_at: number | null;
    last_success_at: number | null;
    last_error_at: number | null;
    last_error_stage: 'state' | 'database_backup' | 'verification' | 'retention' | 'restore' | 'unknown' | null;
    backup_name: string | null;
    backup_sha256: string | null;
    backup_size_bytes: number | null;
    instance_id: string | null;
    content_verified_at: number | null;
    schema_version: number | null;
    interval_milliseconds: number | null;
    keep_count: number | null;
    retained_count: number | null;
    maximum_age_milliseconds: number | null;
    backup_required: boolean;
    backup_in_progress: boolean;
    backup_available: boolean;
    recovery_required: boolean;
    clock_moved_backwards: boolean;
    configuration_mismatch: boolean;
    instance_matches: boolean | null;
};
export type ResourceId = string;
export type AdminLoginRequest = {
    password: string;
    remember_me?: boolean;
};
export type AdminSetupRequest = {
    password: string;
    setup_token?: string;
};
export type AdminLoginEnvelope = {
    data: {
        username: string;
        csrf_token: string;
        idle_expires_at: string;
        absolute_expires_at: string;
    };
};
export type OfficialUpdateEnvelope = {
    data: OfficialUpdate | OfficialUpdateDisabled;
};
export type OfficialUpdateDisabled = {
    status: 'disabled';
    current_version: string;
    checked_at: string;
    reason: string;
};
export type OfficialUpdate = {
    breaking_changes?: string;
    upgrade_notes?: string;
    release_notes?: string;
    status: 'update_available' | 'up_to_date' | 'ahead';
    current_version: string;
    latest_version: string;
    release_url: string;
    published_at: string;
    checked_at: string;
};
export type AdminTokenScope = 'read' | 'operate' | 'secrets';
export type CreateAdminTokenRequest = {
    name: string;
    scopes: Array<AdminTokenScope>;
    expires_at: string;
};
export type AdminToken = {
    token_id: ResourceId;
    name: string;
    prefix: string;
    scopes: Array<AdminTokenScope>;
    created_by: string;
    created_at: string;
    expires_at: string;
    revoked_at: string | null;
    last_used_at: string | null;
};
export type AdminSessionEnvelope = {
    data: {
        username: string;
        csrf_token_required: true;
        idle_expires_at: string;
        absolute_expires_at: string;
    };
};
export type AdminLoginSessionListEnvelope = {
    data: Array<AdminLoginSession>;
};
export type AdminLoginSession = {
    session_id: string;
    is_current: boolean;
    user_agent: string | null;
    ip_address: string | null;
    auth_method: 'password';
    last_seen_at: string;
    expires_at: string;
};
export type AdminRevokeOthersEnvelope = {
    data: {
        revoked_sessions: number;
    };
};
export type AdminPasswordChangeRequest = {
    current_password: string;
    new_password: string;
};
export type AdminEmptyRequest = {
    [key: string]: never;
};
export type AdminRevokeAllEnvelope = {
    data: {
        revoked_sessions: number;
    };
};
export type RuntimeSettingsEnvelope = {
    data: RuntimeSettings;
};
export type AdminAccess = {
    enabled: boolean;
    cidrs: Array<string>;
};
export type AdminAccessRequest = {
    revision: number;
    enabled: boolean;
    cidrs: Array<string>;
};
export type AdminAccessView = {
    revision: number;
    enabled: boolean;
    cidrs: Array<string>;
    current_ip: string | null;
};
export type AdminAccessEnvelope = {
    data: AdminAccessView;
};
export type RuntimeSettings = {
    admin_access: AdminAccess;
    revision: number;
    payment_revision: number;
    updated_at: string;
    collection_policy: CollectionPolicyRequest;
    advanced: AdvancedSettings;
    backup: BackupSettings;
    display: DisplaySettings;
};
export type AdvancedSettings = {
    checkout_key_rotation_days: number;
    checkout_terminal_observation_seconds: number;
};
export type DashboardChartType = 'AREA' | 'BAR' | 'CUMULATIVE';
export type SystemName = string;
export type DisplaySettings = {
    system_name: SystemName;
    checkout_not_found_detail: string | null;
    dashboard_chart_type: DashboardChartType;
};
export type BackupSettings = {
    interval_seconds: number;
    keep_count: number;
};
export type RuntimeSecretName = 'api_secret' | 'provider_private_key' | 'provider_public_key' | 'webhook_secret';
export type RuntimeSecretMetadata = {
    configured: boolean;
    version: number | null;
    fingerprint: Sha256Fingerprint | null;
    masked: string | null;
    updatedAt: number | null;
};
export type AdvancedSettingsRequest = {
    revision: number;
    checkout_key_rotation_days: number;
    checkout_terminal_observation_seconds: number;
};
export type DisplaySettingsRequest = {
    system_name?: SystemName;
    revision: number;
    checkout_not_found_detail?: string | null;
    dashboard_chart_type: DashboardChartType;
};
export type BackupSettingsRequest = {
    revision: number;
    interval_seconds: number;
    keep_count: number;
};
export type PendingApplicationKey = {
    change_id: string;
    public_key: string;
    fingerprint: Sha256Fingerprint;
    app_id: string;
    environment: 'PRODUCTION' | 'SANDBOX';
    created_at: string;
};
export type RegenerateProviderApplicationKeyRequest = {
    revision: number;
    change_id: string;
    base_fingerprint: Sha256Fingerprint;
};
export type ApplicationKeyChangeActionRequest = {
    revision: number;
    change_id: string;
};
export type ActivateProviderApplicationKeyRequest = {
    revision: number;
    change_id: string;
    platform_public_key: string;
};
export type SettingsRevisionRequest = {
    revision: number;
};
export type WebhookSecretRotationEnvelope = {
    data: {
        settings: RuntimeSettings;
        secret: string;
    };
};
export type ApiSecretRotationEnvelope = {
    data: {
        settings: RuntimeSettings;
        client_id: 'default';
        secret: string;
    };
};
export type ProviderApplicationKeyGenerationEnvelope = {
    data: {
        created: boolean;
        settings: RuntimeSettings;
        public_key: string;
        fingerprint: Sha256Fingerprint;
    };
};
export type AdminOrderPageEnvelope = {
    data: Array<AdminOrderSummary>;
    page: {
        next_cursor: string | null;
    };
};
export type AdminOrderDetailEnvelope = {
    data: AdminOrderDetail;
};
export type OrderIdentitySummary = {
    site_name?: string | null;
    api_client_id?: string;
    order_id: ResourceId;
    merchant_order_no: string;
    product_name: string;
    requested_amount_cents: number;
    payable_amount_cents: number;
    received_amount_cents: number | null;
    payment_confirmed_at: string | null;
};
export type ReconciliationLedgerEntrySummary = {
    ledger_entry_id: ResourceId;
    external_event_id: string;
    occurred_at: string;
    amount_cents: number;
    direction: 'CREDIT' | 'DEBIT';
    currency: 'CNY';
    provider_order_no: string | null;
    merchant_order_no: string | null;
    memo: string | null;
    other_account: string | null;
};
export type ReconciliationRawEventSummary = {
    raw_event_id: ResourceId;
    external_event_id: string | null;
    occurred_at_text: string | null;
    amount_text: string | null;
    direction_text: string | null;
    alipay_order_no: string | null;
    merchant_order_no: string | null;
    memo: string | null;
    other_account: string | null;
};
export type ReconciliationIssueContext = {
    order_summary: OrderIdentitySummary | null;
    ledger_entry_summary: ReconciliationLedgerEntrySummary | null;
    raw_event_summary: ReconciliationRawEventSummary | null;
};
export type AdminOrderNotificationSummary = {
    status: 'NOT_CONFIGURED' | 'NO_EVENT' | 'UNMATERIALIZED' | 'PENDING' | 'LEASED' | 'RETRY_WAIT' | 'ACKNOWLEDGED' | 'DEAD_LETTER';
    total_events: number;
    acknowledged_events: number;
};
export type AdminOrderSummary = {
    site_name?: string | null;
    payment_confirmed_at?: string | null;
    notification_summary?: AdminOrderNotificationSummary;
    order_id: ResourceId;
    api_client_id: string;
    merchant_order_no: MerchantOrderNumber;
    requested_amount_cents: number;
    payable_amount_cents: number;
    received_amount_cents: number | null;
    currency: 'CNY';
    product_name: string;
    checkout: CheckoutState;
    payment: PaymentState;
    refund: RefundState;
    refund_mark: AdminRefundMark;
    eligible_from: string;
    created_at: string;
    updated_at: string;
    version: number;
    alipay_account_id?: string | null;
    alipay_account_name?: string | null;
    provider_account_key?: string | null;
};
export type AdminOrderDetail = {
    checkout_available: boolean;
    order_origin: 'NATIVE' | 'EPAY' | 'ADMIN_TEST' | 'UNATTRIBUTED';
    site_name?: string | null;
    order_id: ResourceId;
    api_client_id: string;
    merchant_order_no: MerchantOrderNumber;
    requested_amount_cents: number;
    payable_amount_cents: number;
    received_amount_cents: number | null;
    currency: 'CNY';
    product_name: string;
    note: string | null;
    checkout: CheckoutState;
    payment: PaymentState;
    refund: RefundState;
    refund_mark: AdminRefundMark;
    refund_mark_history: Array<AdminRefundMarkEvent>;
    eligible_from: string;
    notification: OrderNotification;
    latest_notification: {
        event_type: 'PAYMENT_CONFIRMED' | 'PAYMENT_DISPUTED' | 'REFUND_UPDATED';
        status: 'UNMATERIALIZED' | 'PENDING' | 'LEASED' | 'RETRY_WAIT' | 'ACKNOWLEDGED' | 'DEAD_LETTER';
        completed_at: string | null;
    } | null;
    events: Array<AdminOrderEvent>;
    reconciliation: AdminOrderReconciliation;
    created_at: string;
    updated_at: string;
    version: number;
    alipay_account_id?: string | null;
    alipay_account_name?: string | null;
    provider_account_key?: string | null;
};
export type AdminOrderEvent = {
    event_id: ResourceId;
    sequence: number;
    event_type: 'CREATED' | 'CHECKOUT_CLOSED' | 'CHECKOUT_EXPIRED' | 'PAYMENT_CONFIRMED' | 'PAYMENT_DISPUTED' | 'REFUND_UPDATED';
    occurred_at: string;
    details: {
        [key: string]: unknown;
    };
};
export type AdminOrderReconciliation = {
    matches: Array<PaymentMatchDetail>;
    exceptions: Array<FinancialException>;
};
export type MerchantOrderNumber = string;
export type NotifyUrl = string;
export type ReturnUrl = string;
export type AdminTestPaymentRequest = {
    api_client_id: string;
    test_payment_id: string;
    amount_cents: number;
};
export type AdminTestPaymentOrderEnvelope = {
    data: AdminTestPaymentOrder;
};
export type AdminTestPaymentOrder = OrderFields & {
    alipay_account_id: string | null;
    alipay_account_name: string | null;
};
export type OrderFields = {
    order_id: string;
    merchant_order_no: MerchantOrderNumber;
    requested_amount_cents: number;
    payable_amount_cents: number;
    received_amount_cents: number | null;
    currency: 'CNY';
    product_name: string;
    note: string | null;
    return_url: ReturnUrl | null;
    checkout: AuthenticatedCheckoutState;
    payment: PaymentState;
    refund: RefundState;
    notification: OrderNotification;
    created_at: string;
    updated_at: string;
    version: number;
};
export type OrderNotification = {
    notify_url: NotifyUrl | null;
};
export type AuthenticatedCheckoutState = {
    status: CheckoutStatus;
    token: string;
    state_url: string;
    checkout_url: string;
    expires_at: string;
    closed_at: string | null;
};
export type CheckoutState = {
    status: CheckoutStatus;
    expires_at: string;
    closed_at: string | null;
};
export type CheckoutStatus = 'OPEN' | 'EXPIRED' | 'CLOSED';
export type PaymentStatus = 'UNPAID' | 'CONFIRMED' | 'DISPUTED';
export type PaymentState = {
    status: PaymentStatus;
    basis: 'NONE' | 'INFERRED' | 'MANUAL';
    received_amount_cents: number | null;
};
export type RefundState = {
    status: 'NONE' | 'PARTIAL' | 'FULL';
};
export type CheckoutVerification = {
    id: string;
    state: 'WAITING' | 'SCANNING' | 'RECONCILING' | 'COMPLETED' | 'FAILED';
    requested_at: string;
    covered_until?: string;
    retry_after_seconds: number;
};
export type PublicCheckoutEnvelope = {
    data: {
        display?: {
            theme_mode?: 'system' | 'light' | 'dark';
            desktop_layout?: 'split' | 'showcase' | 'terminal' | 'cashier' | 'banner' | 'card' | 'compact' | 'receipt';
            split_reverse?: boolean;
            brand_accent?: 'default' | 'alipay' | 'emerald' | 'indigo' | 'violet' | 'rose' | 'amber';
            brand_color?: string | null;
            brand_secondary_color?: string | null;
            bg_color_light?: string | null;
            bg_color_dark?: string | null;
            surface_style?: 'clean' | 'tinted' | 'gradient' | 'mesh' | 'grid' | 'dots';
            card_style?: 'elevated' | 'bordered' | 'glass' | 'flat';
            card_width?: 'narrow' | 'standard' | 'wide';
            density?: 'compact' | 'comfortable' | 'spacious';
            corner_style?: 'sharp' | 'rounded' | 'soft';
            font_style?: 'sans' | 'serif' | 'mono';
            amount_emphasis?: 'standard' | 'hero';
            button_style?: 'solid' | 'gradient' | 'soft' | 'outline';
            button_pill?: boolean;
            logo_version?: string | null;
            logo_shape?: 'rounded' | 'circle' | 'wide';
            qr_dot_style?: 'square' | 'rounded';
            qr_center_badge?: 'none' | 'alipay' | 'logo';
            qr_frame_style?: 'minimal' | 'accent' | 'standee';
            qr_fg_color?: string | null;
            qr_size?: 'sm' | 'md' | 'lg';
            bg_blur?: number;
            bg_overlay?: number;
            banner_height?: 'sm' | 'md' | 'lg';
            banner_align?: 'left' | 'center';
            custom_css?: string | null;
            banner_version?: string | null;
            background_version?: string | null;
            support_qr_version?: string | null;
            support_qr_label?: string | null;
            locale?: 'auto' | 'zh-CN' | 'zh-TW' | 'en';
            show_locale_toggle?: boolean;
            auto_return_seconds?: number | null;
            name: string;
            subtitle?: string | null;
            help_url: string | null;
            help_label?: string | null;
            show_brand?: boolean;
            show_product_name: boolean;
            show_merchant_order_no?: boolean;
            show_countdown?: boolean;
            show_amount_adjustment?: boolean;
            show_alipay_launch?: boolean;
            show_theme_toggle?: boolean;
            show_payment_instructions?: boolean;
            show_expired_detail?: boolean;
            show_disputed_detail?: boolean;
            show_closed_detail?: boolean;
            payment_instructions?: string | null;
            adjustment_hint?: string | null;
            notice?: string | null;
            notice_tone?: 'info' | 'warning' | 'danger' | 'success';
            trust_badges?: Array<string>;
            pay_heading?: string | null;
            query_button_label?: string | null;
            footer_text?: string | null;
            highlights?: Array<string>;
            faq?: Array<CheckoutFaqItem>;
            confirmed_guide?: CheckoutConfirmedGuide | null;
            summary_blocks?: Array<'notice' | 'order_meta' | 'breakdown' | 'highlights' | 'trust_badges' | 'faq'>;
            payment_blocks?: Array<'header' | 'amount' | 'qr' | 'instructions' | 'actions'>;
            confirmed_detail?: string | null;
            expired_detail?: string | null;
            disputed_detail?: string | null;
            closed_detail?: string | null;
        };
        verification?: CheckoutVerification;
        merchant_order_no: MerchantOrderNumber;
        requested_amount_cents: number;
        currency: 'CNY';
        product_name: string;
        return_url: ReturnUrl | null;
        payment_instructions: PublicPaymentInstructions | null;
        checkout: CheckoutState;
        payment: PaymentState;
        refund: RefundState;
    };
};
export type PublicPaymentInstructions = {
    payable_amount_cents: number;
    currency: 'CNY';
    collection_code_payload: string;
    fixed_amount_code: boolean;
};
export type FinancialDecisionRequest = {
    financial_operation_id: ResourceId;
    reason: string;
};
export type LinkedFinancialDecisionRequest = {
    financial_operation_id: ResourceId;
    reason: string;
    order_id: ResourceId;
    ledger_entry_id: ResourceId;
};
export type ManualSettlementRequest = {
    financial_operation_id: ResourceId;
    reason?: string | null;
    order_id: ResourceId;
    ledger_entry_id: ResourceId;
    order_version: number;
    ledger_match_count: number;
    previous_refund_order_ids?: Array<ResourceId>;
};
export type LedgerConflictType = 'RAW_PAGE_VARIANT' | 'DUPLICATE_EXTERNAL_ID' | 'MISSING_EXTERNAL_ID' | 'INVALID_AMOUNT' | 'INVALID_TIMESTAMP' | 'INVALID_DIRECTION' | 'INVALID_SHAPE';
export type LedgerConflictResolutionRequest = {
    conflict_operation_id: ResourceId;
    action: 'KEEP_EXISTING' | 'ACKNOWLEDGE_ISOLATED';
    reason: string;
};
export type LedgerConflictPageEnvelope = {
    data: Array<LedgerConflict>;
    page: {
        next_cursor: string | null;
    };
};
export type LedgerConflictDetailEnvelope = {
    data: LedgerConflictDetail;
};
export type LedgerConflictResolutionEnvelope = {
    data: {
        conflict: LedgerConflict;
        operation: LedgerConflictOperation;
        replayed: boolean;
    };
};
export type LedgerConflict = {
    reminder_ignored: boolean;
    conflict_id: ResourceId;
    provider_account_key: string;
    conflict_type: LedgerConflictType;
    raw_page_id: ResourceId | null;
    raw_event_id: ResourceId | null;
    existing_ledger_entry_id: ResourceId | null;
    external_event_id: string | null;
    context?: ReconciliationIssueContext | null;
    existing_semantic_fingerprint: Sha256Fingerprint | null;
    incoming_semantic_fingerprint: Sha256Fingerprint | null;
    details: {
        [key: string]: unknown;
    };
    status: 'OPEN' | 'RESOLVED' | 'IGNORED';
    resolution: {
        [key: string]: unknown;
    } | null;
    resolution_action: 'CONFIRM_VARIANT' | 'KEEP_EXISTING' | 'ACKNOWLEDGE_ISOLATED' | null;
    resolution_operation_id: ResourceId | null;
    resolution_fingerprint: Sha256Fingerprint | null;
    conflict_fingerprint: Sha256Fingerprint;
    created_at: string;
    resolved_at: string | null;
};
export type LedgerConflictDetail = {
    conflict: LedgerConflict;
    raw_page: LedgerConflictRawPage | null;
    incoming_event: LedgerConflictIncomingEvent | null;
    existing_ledger_entry: LedgerConflictExistingEntry | null;
    resolution_operation: LedgerConflictOperation | null;
};
export type LedgerConflictRawPage = {
    raw_page_id: ResourceId;
    ingest_run_id: ResourceId;
    provider_account_key: string;
    window_start: string;
    window_end: string;
    page_no: number;
    page_size: number;
    total_size: number;
    has_more: boolean;
    request_fingerprint: Sha256Fingerprint;
    response_fingerprint: Sha256Fingerprint;
    http_status: number;
    signature_verified: boolean;
    trace_id: string | null;
    received_at: string;
};
export type LedgerConflictIncomingEvent = {
    raw_event_id: ResourceId;
    raw_page_id: ResourceId;
    provider_account_key: string;
    ordinal: number;
    external_event_id: string | null;
    occurred_at_text: string | null;
    amount_text: string | null;
    direction_text: string | null;
    alipay_order_no: string | null;
    merchant_order_no: string | null;
    trans_memo: string | null;
    other_account: string | null;
    payload_fingerprint: Sha256Fingerprint;
    observed_at: string;
};
export type LedgerConflictExistingEntry = {
    ledger_entry_id: ResourceId;
    provider_account_key: string;
    raw_event_id: ResourceId;
    external_event_id: string;
    semantic_fingerprint: Sha256Fingerprint;
    occurred_at: string;
    occurred_at_precision_milliseconds: 1 | 10 | 100 | 1000;
    amount_cents: number;
    direction: 'CREDIT' | 'DEBIT';
    currency: 'CNY';
    alipay_order_no: string | null;
    merchant_order_no: string | null;
    trans_memo: string | null;
    other_account: string | null;
    state: 'UNALLOCATED' | 'CANDIDATE' | 'ALLOCATED' | 'CONFLICT' | 'ISOLATED' | 'IGNORED';
    created_at: string;
    updated_at: string;
};
export type LedgerConflictOperation = {
    conflict_operation_id: ResourceId;
    operation_key: string;
    conflict_id: ResourceId;
    request_fingerprint: Sha256Fingerprint;
    action: 'CONFIRM_VARIANT' | 'KEEP_EXISTING' | 'ACKNOWLEDGE_ISOLATED';
    actor_type: 'SYSTEM' | 'ADMIN';
    actor_id: string | null;
    reason: string;
    created_at: string;
};
export type MatchCandidateEnvelope = {
    data: MatchCandidate;
};
export type MatchCandidateListEnvelope = {
    data: Array<MatchCandidate>;
};
export type MatchCandidate = {
    candidate_id: ResourceId;
    ledger_entry_id: ResourceId;
    order_id: ResourceId;
    slot_id: ResourceId;
    evidence_type: 'AMOUNT_INFERRED';
    rule_version: 3;
    evidence: {
        [key: string]: unknown;
    };
    candidate_fingerprint: Sha256Fingerprint;
    status: 'ELIGIBLE' | 'SELECTED' | 'SUPERSEDED';
    decided_by_operation_id: ResourceId | null;
    created_at: string;
    updated_at: string;
    decided_at: string | null;
};
export type PaymentMatchEnvelope = {
    data: PaymentMatchDetail;
};
export type PaymentMatchPageEnvelope = {
    data: Array<PaymentMatchDetail>;
    page: {
        next_cursor: string | null;
    };
};
export type PaymentMatch = {
    payment_match_id: ResourceId;
    ledger_entry_id: ResourceId;
    order_id: ResourceId;
    candidate_id: ResourceId | null;
    evidence_type: 'AMOUNT_INFERRED' | 'MANUAL';
    evidence: {
        [key: string]: unknown;
    };
    status: 'SETTLED' | 'REVERSED';
    created_by_operation_id: ResourceId;
    resolved_by_operation_id: ResourceId | null;
    created_at: string;
    updated_at: string;
    resolved_at: string | null;
};
export type PaymentMatchDetail = {
    creation_operation: FinancialOperation;
    resolution_operation: FinancialOperation | null;
    payment_match_id: ResourceId;
    ledger_entry_id: ResourceId;
    order_id: ResourceId;
    candidate_id: ResourceId | null;
    evidence_type: 'AMOUNT_INFERRED' | 'MANUAL';
    evidence: {
        [key: string]: unknown;
    };
    status: 'SETTLED' | 'REVERSED';
    created_by_operation_id: ResourceId;
    resolved_by_operation_id: ResourceId | null;
    created_at: string;
    updated_at: string;
    resolved_at: string | null;
    candidate: MatchCandidate | null;
    ledger_entry: ReconciliationLedgerEntry;
    order: ReconciliationOrder;
};
export type AdminLedgerEntryState = 'UNALLOCATED' | 'CANDIDATE' | 'ALLOCATED' | 'CONFLICT' | 'ISOLATED' | 'IGNORED';
export type AdminLedgerFacts = {
    amount_cents: number | null;
    occurred_at: string | null;
    occurred_at_precision_milliseconds: 1 | 10 | 100 | 1000 | null;
    occurred_at_interval_end_exclusive: string | null;
    direction: 'CREDIT' | 'DEBIT' | null;
    currency: 'CNY' | null;
    provider_order_no: string | null;
    merchant_order_no: string | null;
    other_account: string | null;
    memo: string | null;
};
export type AdminLedgerGroupFields = {
    ledger_entry_id: ResourceId;
    external_event_id: string;
    environment: 'PRODUCTION' | 'SANDBOX';
    states: Array<AdminLedgerEntryState>;
    source_record_count: number;
    content_consistent: boolean;
    has_conflicts: boolean;
    active_match_count: number;
    reversed_match_count: number;
    last_associated_at: string | null;
    last_handled_at: string | null;
    active_match: (AdminLedgerMatch & {
        status?: 'SETTLED';
    }) | null;
    created_at: string;
    updated_at: string;
};
export type AdminLedgerSummary = AdminLedgerFacts & AdminLedgerGroupFields & {
    alipay_account_id?: string | null;
    alipay_account_name?: string | null;
};
export type AdminLedgerMatch = {
    payment_match_id: ResourceId;
    ledger_entry_id: ResourceId;
    order_id: ResourceId;
    merchant_order_no: string;
    product_name: string;
    api_client_id: string;
    site_name: string | null;
    evidence_type: 'AMOUNT_INFERRED' | 'MANUAL';
    status: 'SETTLED' | 'REVERSED';
    created_at: string;
    resolved_at: string | null;
};
export type AdminLedgerSource = AdminLedgerFacts & {
    ledger_entry_id: ResourceId;
    external_event_id: string;
    provider_account_key: string;
    app_id: string;
    environment: 'PRODUCTION' | 'SANDBOX';
    alipay_account_id: string | null;
    alipay_account_name: string | null;
    raw_event_id: ResourceId;
    semantic_fingerprint: Sha256Fingerprint;
    state: AdminLedgerEntryState;
    amount_cents?: number;
    occurred_at?: string;
    occurred_at_precision_milliseconds?: 1 | 10 | 100 | 1000;
    occurred_at_interval_end_exclusive?: string;
    direction?: 'CREDIT' | 'DEBIT';
    currency?: 'CNY';
    created_at: string;
    updated_at: string;
};
export type AdminLedgerConflict = {
    conflict_id: ResourceId;
    conflict_type: LedgerConflictType;
    status: 'OPEN' | 'RESOLVED' | 'IGNORED';
    existing_ledger_entry_id: ResourceId | null;
    created_at: string;
    resolved_at: string | null;
};
export type AdminLedgerDetail = AdminLedgerFacts & AdminLedgerGroupFields & {
    manual_settlement_allowed: boolean;
    sources: Array<AdminLedgerSource>;
    matches: Array<AdminLedgerMatch>;
    conflicts: Array<AdminLedgerConflict>;
} & {
    alipay_account_id?: string | null;
    alipay_account_name?: string | null;
};
export type AdminLedgerPageEnvelope = {
    data: Array<AdminLedgerSummary>;
    page: {
        next_cursor: string | null;
    };
    environment: 'PRODUCTION' | 'SANDBOX' | null;
};
export type AdminLedgerDetailEnvelope = {
    data: AdminLedgerDetail;
};
export type ReconciliationLedgerEntryEnvelope = {
    data: ReconciliationLedgerEntry;
};
export type ReconciliationLedgerEntry = {
    ledger_entry_id: ResourceId;
    alipay_account_id?: string | null;
    alipay_account_name?: string | null;
    external_event_id: string;
    semantic_fingerprint: Sha256Fingerprint;
    occurred_at: string;
    occurred_at_precision_milliseconds: 1 | 10 | 100 | 1000;
    occurred_at_interval_end_exclusive: string;
    amount_cents: number;
    direction: 'CREDIT' | 'DEBIT';
    currency: 'CNY';
    provider_order_no: string | null;
    merchant_order_no: string | null;
    memo: string | null;
    other_account: string | null;
    state: 'UNALLOCATED' | 'CANDIDATE' | 'ALLOCATED' | 'CONFLICT' | 'ISOLATED' | 'IGNORED';
    created_at: string;
    updated_at: string;
};
export type ReconciliationOrder = {
    order_id: ResourceId;
    api_client_id: string;
    site_name: string | null;
    merchant_order_no: string;
    requested_amount_cents: number;
    payable_amount_cents: number;
    received_amount_cents: number | null;
    currency: 'CNY';
    product_name: string;
    note: string | null;
    checkout_status: 'OPEN' | 'EXPIRED' | 'CLOSED';
    payment_status: 'UNPAID' | 'CONFIRMED' | 'DISPUTED';
    payment_basis: 'NONE' | 'INFERRED' | 'MANUAL';
    refund_status: 'NONE' | 'PARTIAL' | 'FULL';
    eligible_from: string;
    created_at: string;
    expires_at: string;
    closed_at: string | null;
    updated_at: string;
    version: number;
};
export type FinancialOperation = {
    financial_operation_id: ResourceId;
    operation_type: 'AUTO_SETTLEMENT' | 'SUPERSEDE_CANDIDATE' | 'MANUAL_SETTLEMENT' | 'REVERSE_SETTLEMENT' | 'RECORD_REFUND';
    actor_type: 'SYSTEM' | 'ADMIN';
    actor_id: string | null;
    order_id: ResourceId | null;
    ledger_entry_id: ResourceId | null;
    reverses_operation_id: ResourceId | null;
    reason: string | null;
    request_fingerprint: Sha256Fingerprint;
    created_at: string;
};
export type FinancialDecisionEnvelope = {
    data: {
        operation: FinancialOperation;
        payment_match: PaymentMatch;
        order_id: ResourceId;
        ledger_entry_id: ResourceId;
        order_version: number;
        replayed: boolean;
    };
};
export type RefundDecisionEnvelope = {
    data: {
        operation: FinancialOperation;
        refund_record_id: ResourceId;
        order_id: ResourceId;
        ledger_entry_id: ResourceId;
        refund_status: 'PARTIAL' | 'FULL';
        order_version: number;
        replayed: boolean;
    };
};
export type FinancialExceptionEnvelope = {
    data: FinancialException;
};
export type FinancialExceptionPageEnvelope = {
    data: Array<FinancialException>;
    page: {
        next_cursor: string | null;
    };
};
export type FinancialException = {
    reminder_ignored: boolean;
    exception_id: ResourceId;
    provider_account_key: string;
    exception_type: 'UNMATCHED_CREDIT' | 'UNMATCHED_DEBIT' | 'AMBIGUOUS_MATCH' | 'CHECKOUT_ENDED_PAYMENT' | 'DUPLICATE_PAYMENT' | 'AMOUNT_MISMATCH' | 'UNLINKED_REFUND' | 'RECONCILIATION_CONFLICT';
    ledger_entry_id: ResourceId | null;
    order_id: ResourceId | null;
    candidate_id: ResourceId | null;
    context_key: string;
    context?: ReconciliationIssueContext | null;
    details: {
        [key: string]: unknown;
    };
    exception_fingerprint: Sha256Fingerprint;
    status: 'OPEN' | 'RESOLVED';
    resolution_operation_id: ResourceId | null;
    resolution: {
        [key: string]: unknown;
    } | null;
    created_at: string;
    resolved_at: string | null;
};
export type WebhookDeliveryStatus = 'PENDING' | 'LEASED' | 'RETRY_WAIT' | 'ACKNOWLEDGED' | 'DEAD_LETTER';
export type WebhookAttemptOutcome = 'STARTED' | 'ACKNOWLEDGED' | 'RETRYABLE_FAILURE' | 'PERMANENT_FAILURE' | 'OUTCOME_UNKNOWN';
export type WebhookPayload = {
    schema: string;
    event_id: ResourceId;
    event_type: string;
    financial_operation_id: ResourceId;
    order_id: ResourceId;
    merchant_order_no: MerchantOrderNumber;
    product_name: string;
    note: string | null;
    requested_amount_cents: number;
    payable_amount_cents: number;
    received_amount_cents: number;
    currency: 'CNY';
    payment_status: 'UNPAID' | 'CONFIRMED' | 'DISPUTED';
    payment_basis: 'NONE' | 'INFERRED' | 'MANUAL';
    refund_status: 'NONE' | 'PARTIAL' | 'FULL';
    event_details: {
        [key: string]: unknown;
    };
    order_version: number;
    occurred_at: number;
    [key: string]: unknown;
};
export type WebhookEvent = {
    event_id: ResourceId;
    event_type: string;
    order_id: ResourceId;
    order_version: number;
    payload: WebhookPayload;
    payload_fingerprint: Sha256Fingerprint;
    created_at: string;
};
export type WebhookDeliveryFields = {
    delivery_id: ResourceId;
    event_id: ResourceId;
    target_id: ResourceId;
    generation: number;
    predecessor_delivery_id: ResourceId | null;
    request_key: ResourceId;
    requested_by_type: 'SYSTEM' | 'ADMIN';
    requested_by_actor_id: string | null;
    reason: string | null;
    status: WebhookDeliveryStatus;
    attempt_count: number;
    next_attempt_at: string | null;
    lease_expires_at: string | null;
    acknowledged_at: string | null;
    dead_lettered_at: string | null;
    last_error_code: string | null;
    created_at: string;
    updated_at: string;
};
export type WebhookDelivery = WebhookDeliveryFields;
export type WebhookDeliverySummary = WebhookDeliveryFields & {
    reminder_ignored?: boolean;
    is_latest: boolean;
    redelivery_blocked_reason?: WebhookRedeliveryBlockedReason;
    last_http_status?: number | null;
    order_summary?: OrderIdentitySummary | null;
    event: {
        event_type: string;
        order_id: ResourceId;
    };
    target: {
        format: 'NATIVE_JSON_V2' | 'EPAY_V1' | 'EPAY_V2';
        target_url: NotifyUrl;
        url_fingerprint: Sha256Fingerprint;
    };
};
export type WebhookDeliveryPageEnvelope = {
    data: Array<WebhookDeliverySummary>;
    page: {
        next_cursor: string | null;
    };
};
export type WebhookTarget = {
    target_id: ResourceId;
    order_id: ResourceId;
    api_client_id: string;
    site_name?: string | null;
    format: 'NATIVE_JSON_V2' | 'EPAY_V1' | 'EPAY_V2';
    target_url: NotifyUrl;
    allowed_origin: string;
    url_fingerprint: Sha256Fingerprint;
    created_at: string;
};
export type WebhookDeliveryDetail = {
    reminder_ignored?: boolean;
    redelivery_blocked_reason?: WebhookRedeliveryBlockedReason;
    latest_delivery_id?: string;
    is_latest: boolean;
    delivery: WebhookDelivery;
    event: WebhookEvent;
    target: WebhookTarget;
};
export type WebhookDeliveryDetailEnvelope = {
    data: WebhookDeliveryDetail;
};
export type OrderWebhookDeliveryDetail = {
    reminder_ignored?: boolean;
    redelivery_blocked_reason?: WebhookRedeliveryBlockedReason;
    latest_delivery_id?: string;
    is_latest: boolean;
    delivery: WebhookDelivery;
    event: WebhookEvent;
    target: WebhookTarget;
    attempts: Array<WebhookAttempt>;
};
export type WebhookRedeliveryBlockedReason = 'payment_confirmation_revoked' | 'historical_refund' | null;
export type OrderWebhookDeliveryPageEnvelope = {
    data: Array<OrderWebhookDeliveryDetail>;
    page: {
        next_cursor: string | null;
    };
};
export type WebhookAttempt = {
    protocol?: 'native' | 'epay_v1' | 'epay_v2';
    native_version?: 1 | 2;
    previous_key_id?: string | null;
    request_method?: 'GET' | 'POST';
    request_url?: string | null;
    request_fingerprint?: Sha256Fingerprint | null;
    attempt_id: ResourceId;
    delivery_id: ResourceId;
    attempt_number: number;
    key_version: number;
    key_id: ResourceId;
    request_timestamp: number;
    request_body_fingerprint: Sha256Fingerprint;
    outcome: WebhookAttemptOutcome;
    resolved_addresses_fingerprint: Sha256Fingerprint | null;
    connected_address: string | null;
    http_status: number | null;
    response_bytes: number | null;
    response_fingerprint: Sha256Fingerprint | null;
    ack_code: string | null;
    error_code: string | null;
    started_at: string;
    finished_at: string | null;
};
export type WebhookAttemptListEnvelope = {
    data: Array<WebhookAttempt>;
};
export type WebhookRedeliveryRequest = {
    redelivery_id: ResourceId;
    reason: string;
};
export type WebhookRedeliveryEnvelope = {
    data: {
        delivery: WebhookDelivery;
        replayed: boolean;
    };
};
export type WebhookRetryRequest = {
    [key: string]: never;
};
export type WebhookRetryEnvelope = {
    data: {
        delivery: WebhookDelivery;
    };
};
export type WebhookBatchRetryRequest = {
    delivery_ids: Array<ResourceId>;
};
export type WebhookBatchRetryItemResult = {
    delivery_id: ResourceId;
    outcome: 'started' | 'queued' | 'skipped';
    delivery: WebhookDelivery | null;
    code: string | null;
    message: string | null;
};
export type WebhookBatchRetryEnvelope = {
    data: {
        accepted_count: number;
        started_count: number;
        queued_count: number;
        skipped_count: number;
        items: Array<WebhookBatchRetryItemResult>;
    };
};
export type WebhookBatchRedeliverRequest = {
    operation_id: ResourceId;
    reason: string;
    delivery_ids: Array<ResourceId>;
};
export type WebhookBatchRedeliverItemResult = {
    source_delivery_id: ResourceId;
    outcome: 'created' | 'replayed' | 'skipped';
    delivery: WebhookDelivery | null;
    code: string | null;
    message: string | null;
};
export type WebhookBatchRedeliverEnvelope = {
    data: {
        operation_id: ResourceId;
        created_count: number;
        replayed_count: number;
        skipped_count: number;
        items: Array<WebhookBatchRedeliverItemResult>;
    };
};
export type Sha256Fingerprint = string;
export type ErrorCode = 'epay_revision_conflict' | 'epay_secret_missing' | 'epay_not_configured' | 'audit_event_not_found' | 'audit_query_unavailable' | 'alipay_account_not_found' | 'alipay_accounts_unavailable' | 'alipay_account_revision_conflict' | 'alipay_account_creation_conflict' | 'alipay_account_in_use' | 'alipay_account_app_conflict' | 'alipay_account_not_configured' | 'site_collection_required' | 'site_collection_invalid' | 'admin_ip_not_allowed' | 'admin_token_invalid' | 'admin_token_forbidden' | 'admin_token_not_found' | 'admin_operation_conflict' | 'refund_mark_version_conflict' | 'refund_mark_not_allowed' | 'work_item_not_found' | 'work_item_ended' | 'amount_slots_exhausted' | 'no_eligible_amount' | 'cursor_invalid' | 'cursor_expired' | 'webhook_diagnostic_busy' | 'api_authentication_failed' | 'api_client_invalid' | 'api_nonce_replayed' | 'api_rate_limited' | 'asset_not_found' | 'auth_rate_limited' | 'backup_list_unavailable' | 'backup_not_found' | 'backup_changed' | 'backup_unavailable' | 'maintenance_job_not_found' | 'maintenance_operation_conflict' | 'maintenance_in_progress' | 'maintenance_unavailable' | 'service_stopping' | 'candidate_not_found' | 'candidate_set_changed' | 'checkout_code_generation_failed' | 'checkout_code_not_found' | 'checkout_logo_not_found' | 'checkout_not_found' | 'checkout_theme_not_found' | 'checkout_theme_revision_conflict' | 'checkout_theme_limit_exceeded' | 'checkout_asset_not_found' | 'checkout_asset_invalid' | 'checkout_asset_version_conflict' | 'checkout_asset_owner_not_found' | 'csrf_invalid' | 'duplicate_json_key' | 'event_not_found' | 'financial_clock_unavailable' | 'financial_exception_not_found' | 'forwarded_header_invalid' | 'idempotency_conflict' | 'identity_already_initialized' | 'identity_not_initialized' | 'setup_token_invalid' | 'internal_error' | 'invalid_content_length' | 'invalid_credentials' | 'invalid_json' | 'ledger_conflict_action_not_allowed' | 'ledger_conflict_not_found' | 'ledger_conflict_operation_conflict' | 'ledger_conflict_state_conflict' | 'ledger_entry_not_found' | 'ledger_unavailable' | 'ledger_scan_unavailable' | 'match_not_found' | 'match_state_conflict' | 'merchant_order_no_conflict' | 'operation_conflict' | 'order_clock_unavailable' | 'order_not_found' | 'order_already_closed' | 'order_already_expired' | 'order_close_not_allowed' | 'order_archived' | 'origin_not_allowed' | 'password_unchanged' | 'current_password_incorrect' | 'password_work_busy' | 'provider_application_key_missing' | 'provider_application_key_rotation_not_supported' | 'provider_application_key_change_pending' | 'provider_application_key_change_conflict' | 'provider_application_key_verification_failed' | 'provider_switch_blocked' | 'public_checkout_rate_limited' | 'reconciliation_not_ready' | 'reconciliation_unavailable' | 'request_body_too_large' | 'request_body_unreadable' | 'return_url_invalid' | 'return_url_not_allowed' | 'route_not_found' | 'session_invalid' | 'settings_not_configured' | 'settings_revision_conflict' | 'settings_unavailable' | 'settings_validation_failed' | 'system_not_configured' | 'system_not_ready' | 'unsupported_media_type' | 'update_check_unavailable' | 'validation_failed' | 'webhook_delivery_not_found' | 'webhook_delivery_state_conflict' | 'webhook_payment_confirmation_revoked' | 'webhook_disabled' | 'webhook_operation_conflict' | 'webhook_signing_key_rollback' | 'webhook_signing_key_unavailable' | 'webhook_target_inactive' | 'webhook_target_invalid' | 'webhook_target_not_allowed' | 'webhook_unavailable' | 'site_not_found' | 'site_scope_conflict' | 'site_revision_conflict' | 'site_operation_conflict' | 'site_client_id_conflict' | 'site_has_history' | 'site_paused' | 'site_order_limit_exceeded' | 'site_secret_missing' | 'demo_read_only';
export type ErrorEnvelope = {
    error: {
        code: ErrorCode;
        message: string;
        request_id: string;
        fields?: {
            [key: string]: string;
        };
    };
};
export type SitePolicy = {
    orders: {
        order_ttl_seconds: number;
        amount_offset_mode?: 'INCREASE' | 'DECREASE' | 'BIDIRECTIONAL';
        allow_zero_amount_offset?: boolean;
        amount_offset_maximum_cents: number;
        amount_reuse_cooldown_seconds: number;
        pending_order_limit: number | null;
    };
    display: {
        checkout_theme_id?: string | null;
        checkout_theme_mode?: 'system' | 'light' | 'dark';
        checkout_name: string;
        checkout_subtitle?: string | null;
        checkout_help_url: string | null;
        checkout_desktop_layout?: 'split' | 'showcase' | 'terminal' | 'cashier' | 'banner' | 'card' | 'compact' | 'receipt';
        checkout_split_reverse?: boolean;
        checkout_brand_accent?: 'default' | 'alipay' | 'emerald' | 'indigo' | 'violet' | 'rose' | 'amber';
        checkout_brand_color?: string | null;
        checkout_brand_secondary_color?: string | null;
        checkout_bg_color_light?: string | null;
        checkout_bg_color_dark?: string | null;
        checkout_surface_style?: 'clean' | 'tinted' | 'gradient' | 'mesh' | 'grid' | 'dots';
        checkout_card_style?: 'elevated' | 'bordered' | 'glass' | 'flat';
        checkout_card_width?: 'narrow' | 'standard' | 'wide';
        checkout_density?: 'compact' | 'comfortable' | 'spacious';
        checkout_corner_style?: 'sharp' | 'rounded' | 'soft';
        checkout_font_style?: 'sans' | 'serif' | 'mono';
        checkout_amount_emphasis?: 'standard' | 'hero';
        checkout_button_style?: 'solid' | 'gradient' | 'soft' | 'outline';
        checkout_button_pill?: boolean;
        checkout_logo_png_base64?: string | null;
        checkout_logo_shape?: 'rounded' | 'circle' | 'wide';
        checkout_qr_dot_style?: 'square' | 'rounded';
        checkout_qr_center_badge?: 'none' | 'alipay' | 'logo';
        checkout_qr_frame_style?: 'minimal' | 'accent' | 'standee';
        checkout_qr_fg_color?: string | null;
        checkout_qr_size?: 'sm' | 'md' | 'lg';
        checkout_bg_blur?: number;
        checkout_bg_overlay?: number;
        checkout_banner_height?: 'sm' | 'md' | 'lg';
        checkout_banner_align?: 'left' | 'center';
        checkout_custom_css?: string | null;
        checkout_support_qr_label?: string | null;
        checkout_locale?: 'auto' | 'zh-CN' | 'zh-TW' | 'en';
        checkout_show_locale_toggle?: boolean;
        checkout_auto_return_seconds?: number | null;
        checkout_help_label?: string | null;
        checkout_show_brand?: boolean;
        checkout_show_product_name: boolean;
        checkout_show_merchant_order_no?: boolean;
        checkout_show_countdown?: boolean;
        checkout_show_amount_adjustment?: boolean;
        checkout_show_alipay_launch?: boolean;
        checkout_show_theme_toggle?: boolean;
        checkout_show_payment_instructions?: boolean;
        checkout_show_expired_detail?: boolean;
        checkout_show_disputed_detail?: boolean;
        checkout_show_closed_detail?: boolean;
        checkout_payment_instructions?: string | null;
        checkout_adjustment_hint?: string | null;
        checkout_notice?: string | null;
        checkout_notice_tone?: 'info' | 'warning' | 'danger' | 'success';
        checkout_trust_badges?: Array<string>;
        checkout_pay_heading?: string | null;
        checkout_query_button_label?: string | null;
        checkout_footer_text?: string | null;
        checkout_highlights?: Array<string>;
        checkout_faq?: Array<CheckoutFaqItem>;
        checkout_confirmed_guide?: CheckoutConfirmedGuide | null;
        checkout_summary_blocks?: Array<'notice' | 'order_meta' | 'breakdown' | 'highlights' | 'trust_badges' | 'faq'>;
        checkout_payment_blocks?: Array<'header' | 'amount' | 'qr' | 'instructions' | 'actions'>;
        checkout_confirmed_detail?: string | null;
        checkout_expired_detail?: string | null;
        checkout_disputed_detail?: string | null;
        checkout_closed_detail?: string | null;
    };
    notification_delivery: {
        timeout_milliseconds: number;
        maximum_attempts: number;
        retry_base_seconds: number;
        retry_maximum_seconds: number;
    };
};
export type SiteConfiguration = {
    collection?: SiteCollection;
    name: string;
    accepting_orders: boolean;
    notifications_enabled: boolean;
    notification_origin: string | null;
    return_origin: string | null;
    policy: SitePolicy;
};
export type CreateSiteRequest = {
    operation_id: string;
    client_id?: string;
    configuration: SiteConfiguration;
};
export type ChangeSiteClientIdRequest = {
    operation_id: string;
    revision: number;
    client_id: string;
};
export type UpdateSiteRequest = {
    revision: number;
    configuration: SiteConfiguration;
};
export type UpdateSiteDefaultsRequest = {
    revision: number;
    policy: SitePolicy;
};
export type CollectionPolicyRequest = {
    revision: number;
    timeout_milliseconds: number;
    scan_interval_seconds: number;
    active_scan_interval_seconds: number;
    minimum_scan_interval_seconds: number;
    safety_lag_seconds: number;
    maximum_success_age_seconds: number;
};
export type SiteEpayConfiguration = {
    client_id: string;
    pid: string;
    revision: number;
    v1_enabled: boolean;
    v2_enabled: boolean;
    v1_key_version: number;
    merchant_key_version: number;
    platform_key_version: number;
    public_origin: string;
};
export type SiteEpayEnvelope = {
    data: SiteEpayConfiguration;
};
export type UpdateSiteEpayRequest = {
    revision: number;
    v1_enabled: boolean;
    v2_enabled: boolean;
};
export type EpaySecretEnvelope = {
    data: {
        secret: string;
        public_key: string | null;
    };
};
export type EpaySecretRotationEnvelope = {
    data: {
        configuration: SiteEpayConfiguration;
        secret: string;
        public_key: string | null;
    };
};
export type IntegrationExportRequest = {
    protocol: 'native' | 'epay_v1' | 'epay_v2';
    site_revision: number;
    epay_revision: number;
    notify_url: string;
    return_url?: string;
};
export type Site = {
    client_id: string;
    api_client_id?: string;
    revision: number;
    configuration: SiteConfiguration;
    secrets: {
        api_secret: boolean;
        webhook_secret: boolean;
    };
    api_key_id?: string | null;
    api_previous_expires_at?: string | null;
    webhook_previous_expires_at?: string | null;
    webhook_key_id?: string | null;
    created_at: string;
    updated_at: string;
    deleted_at: string | null;
};
export type SiteEnvelope = {
    data: Site;
};
export type SiteListEnvelope = {
    data: Array<Site>;
    page: {
        next_cursor: string | null;
    };
};
export type SiteDefaultsEnvelope = {
    data: {
        revision: number;
        policy: SitePolicy;
    };
};
export type SiteKeyRotationRequest = {
    revision: number;
    grace_seconds?: number;
};
export type WebhookDiagnosticRequest = {
    revision: number;
    notify_url: NativeMerchantUrl;
};
export type WebhookDiagnosticEnvelope = {
    data: {
        simulated?: boolean;
        event_id: NativeResourceId;
        acknowledged: boolean;
        http_status: number | null;
        elapsed_ms: number;
        dns: 'ok' | 'failed' | 'unknown';
        tls: 'ok' | 'failed' | 'unknown';
        error_code: string | null;
    };
};
export type SiteSecretEnvelope = {
    data: {
        secret: string;
        key_id?: string | null;
    };
};
export type SiteSecretRotationEnvelope = {
    data: {
        site: Site;
        secret: string;
        key_id?: string | null;
    };
};
export type CollectionPolicyEnvelope = {
    data: CollectionPolicyRequest;
};
export type EmptyObjectRequest = {
    [key: string]: never;
};
export type CheckoutFaqItem = {
    q: string;
    a: string;
};
export type CheckoutConfirmedGuide = {
    title: string;
    body: string | null;
    cta_label: string | null;
    cta_url: string | null;
};
export type CheckoutAssetVersions = {
    banner_version: string | null;
    background_version: string | null;
    support_qr_version: string | null;
};
export type CheckoutAssetVersionsEnvelope = {
    data: {
        own: CheckoutAssetVersions;
        effective: CheckoutAssetVersions;
    };
};
export type CheckoutAssetMetadata = {
    asset_id: string;
    owner_type: 'site' | 'theme' | 'defaults';
    owner_id: string;
    asset_kind: 'banner' | 'background' | 'support_qr';
    mime_type: 'image/png' | 'image/webp';
    width: number;
    height: number;
    byte_size: number;
    version: string;
    updated_at: number;
};
export type CheckoutAssetMetadataEnvelope = {
    data: CheckoutAssetMetadata;
};
export type CheckoutThemeConfig = {
    checkout_theme_mode?: 'system' | 'light' | 'dark';
    checkout_desktop_layout?: 'split' | 'showcase' | 'terminal' | 'cashier' | 'banner' | 'card' | 'compact' | 'receipt';
    checkout_split_reverse?: boolean;
    checkout_brand_accent?: 'default' | 'alipay' | 'emerald' | 'indigo' | 'violet' | 'rose' | 'amber';
    checkout_brand_color?: string | null;
    checkout_brand_secondary_color?: string | null;
    checkout_bg_color_light?: string | null;
    checkout_bg_color_dark?: string | null;
    checkout_surface_style?: 'clean' | 'tinted' | 'gradient' | 'mesh' | 'grid' | 'dots';
    checkout_card_style?: 'elevated' | 'bordered' | 'glass' | 'flat';
    checkout_card_width?: 'narrow' | 'standard' | 'wide';
    checkout_density?: 'compact' | 'comfortable' | 'spacious';
    checkout_corner_style?: 'sharp' | 'rounded' | 'soft';
    checkout_font_style?: 'sans' | 'serif' | 'mono';
    checkout_amount_emphasis?: 'standard' | 'hero';
    checkout_button_style?: 'solid' | 'gradient' | 'soft' | 'outline';
    checkout_button_pill?: boolean;
    checkout_logo_shape?: 'rounded' | 'circle' | 'wide';
    checkout_qr_dot_style?: 'square' | 'rounded';
    checkout_qr_center_badge?: 'none' | 'alipay' | 'logo';
    checkout_qr_frame_style?: 'minimal' | 'accent' | 'standee';
    checkout_qr_fg_color?: string | null;
    checkout_qr_size?: 'sm' | 'md' | 'lg';
    checkout_bg_blur?: number;
    checkout_bg_overlay?: number;
    checkout_banner_height?: 'sm' | 'md' | 'lg';
    checkout_banner_align?: 'left' | 'center';
    checkout_custom_css?: string | null;
    checkout_summary_blocks?: Array<'notice' | 'order_meta' | 'breakdown' | 'highlights' | 'trust_badges' | 'faq'>;
    checkout_payment_blocks?: Array<'header' | 'amount' | 'qr' | 'instructions' | 'actions'>;
};
export type CheckoutThemeSyncPreviewEnvelope = {
    data: {
        revision: number;
        preview_token: string;
        sites: Array<{
            client_id: string;
            name: string;
            revision: number;
            changed_fields: Array<string>;
        }>;
    };
};
export type CheckoutThemeSnapshot = {
    theme_id: string;
    name: string;
    description: string | null;
    revision: number;
    theme_config: CheckoutThemeConfig;
    assets: CheckoutAssetVersions;
    bound_site_count: number;
    created_at: number;
    updated_at: number;
};
export type CheckoutThemeEnvelope = {
    data: CheckoutThemeSnapshot;
};
export type CheckoutThemeListEnvelope = {
    data: Array<CheckoutThemeSnapshot>;
};
export type CheckoutThemeMutationEnvelope = {
    data: {
        theme: CheckoutThemeSnapshot;
        synced_site_count: number;
    };
};
export type CheckoutThemeDeleteEnvelope = {
    data: {
        unbound_site_count: number;
    };
};
export type CreateCheckoutThemeRequest = {
    name: string;
    description?: string | null;
    theme_config: CheckoutThemeConfig;
    clone_assets_from?: {
        owner_type: 'site' | 'theme' | 'defaults';
        owner_id: string;
        inherit_theme_id?: string | null;
    };
};
export type UpdateCheckoutThemeRequest = {
    revision: number;
    name: string;
    description?: string | null;
    theme_config: CheckoutThemeConfig;
};
export type NativeApiClientId = NativeSiteId;
export type NativeApiKeyId = NativeResourceId;
export type NativeApiTimestamp = NativeSignatureTime;
export type NativeApiNonce = string;
export type NativeOrderId = NativeResourceId;
export type NativeMerchantOrderNo = NativeMerchantOrderNumber;
export type NativeEventId = NativeResourceId;
export type NativeLimit = number;
export type NativeCursor2 = NativeCursor;
export type LatestDeliveryOnly = boolean;
export type CreatedFrom = string;
export type CreatedTo = string;
export type RequestId = string;
export type OrderId = ResourceId;
export type ExpectedCheckoutAssetVersion = string;
export type AdminOriginOrBearer = string;
export type AdminOrigin = string;
export type CandidateId = ResourceId;
export type LedgerEntryId = ResourceId;
export type PaymentMatchId = ResourceId;
export type ExceptionId = ResourceId;
export type ConflictId = ResourceId;
export type WebhookDeliveryId = ResourceId;
export type FinancialDecision = FinancialDecisionRequest;
export type LinkedFinancialDecision = LinkedFinancialDecisionRequest;
export type ManualSettlement = ManualSettlementRequest;
export type ListAdminTokensData = {
    body?: never;
    path?: never;
    query?: never;
    url: '/api/admin/v1/tokens';
};
export type ListAdminTokensErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
};
export type ListAdminTokensError = ListAdminTokensErrors[keyof ListAdminTokensErrors];
export type ListAdminTokensResponses = {
    200: {
        data: Array<AdminToken>;
    };
};
export type ListAdminTokensResponse = ListAdminTokensResponses[keyof ListAdminTokensResponses];
export type CreateAdminTokenData = {
    body: CreateAdminTokenRequest;
    headers?: {
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/tokens';
};
export type CreateAdminTokenErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type CreateAdminTokenError = CreateAdminTokenErrors[keyof CreateAdminTokenErrors];
export type CreateAdminTokenResponses = {
    201: {
        data: {
            token: string;
            record: AdminToken;
        };
    };
};
export type CreateAdminTokenResponse = CreateAdminTokenResponses[keyof CreateAdminTokenResponses];
export type RevokeAdminTokenData = {
    body: EmptyObjectRequest;
    headers?: {
        Origin?: string;
    };
    path: {
        tokenId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/tokens/{tokenId}/actions/revoke';
};
export type RevokeAdminTokenErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type RevokeAdminTokenError = RevokeAdminTokenErrors[keyof RevokeAdminTokenErrors];
export type RevokeAdminTokenResponses = {
    204: void;
};
export type RevokeAdminTokenResponse = RevokeAdminTokenResponses[keyof RevokeAdminTokenResponses];
export type ListAuditEventsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        source?: 'core' | 'activity';
        category?: 'identity' | 'configuration' | 'orders' | 'reconciliation' | 'notifications' | 'requests' | 'background' | 'maintenance' | 'audit' | 'other';
        action?: string;
        outcome?: 'SUCCESS' | 'FAILURE';
        actor_type?: 'SYSTEM' | 'ANONYMOUS' | 'ADMIN' | 'API_CLIENT';
        site_id?: string;
        source_address?: string;
        created_from?: string;
        created_to?: string;
        q?: string;
        deduplicate_http?: boolean;
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/audit-events';
};
export type ListAuditEventsErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListAuditEventsError = ListAuditEventsErrors[keyof ListAuditEventsErrors];
export type ListAuditEventsResponses = {
    200: AuditEventPage;
};
export type ListAuditEventsResponse = ListAuditEventsResponses[keyof ListAuditEventsResponses];
export type GetAuditMetadataData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/audit-events/meta';
};
export type GetAuditMetadataErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetAuditMetadataError = GetAuditMetadataErrors[keyof GetAuditMetadataErrors];
export type GetAuditMetadataResponses = {
    200: AuditMetadataEnvelope;
};
export type GetAuditMetadataResponse = GetAuditMetadataResponses[keyof GetAuditMetadataResponses];
export type GetAuditEventData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        source: 'core' | 'activity';
        event_id: string;
    };
    query?: never;
    url: '/api/admin/v1/audit-events/{source}/{event_id}';
};
export type GetAuditEventErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetAuditEventError = GetAuditEventErrors[keyof GetAuditEventErrors];
export type GetAuditEventResponses = {
    200: AuditEventEnvelope;
};
export type GetAuditEventResponse = GetAuditEventResponses[keyof GetAuditEventResponses];
export type ExportAuditEventsData = {
    body: AuditExportInput;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/audit-events/export';
};
export type ExportAuditEventsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ExportAuditEventsError = ExportAuditEventsErrors[keyof ExportAuditEventsErrors];
export type ExportAuditEventsResponses = {
    200: string;
};
export type ExportAuditEventsResponse = ExportAuditEventsResponses[keyof ExportAuditEventsResponses];
export type ListAlipayAccountsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/alipay-accounts';
};
export type ListAlipayAccountsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListAlipayAccountsError = ListAlipayAccountsErrors[keyof ListAlipayAccountsErrors];
export type ListAlipayAccountsResponses = {
    200: AlipayAccountListEnvelope;
};
export type ListAlipayAccountsResponse = ListAlipayAccountsResponses[keyof ListAlipayAccountsResponses];
export type CreateAlipayAccountData = {
    body: AlipayAccountInput;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/alipay-accounts';
};
export type CreateAlipayAccountErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type CreateAlipayAccountError = CreateAlipayAccountErrors[keyof CreateAlipayAccountErrors];
export type CreateAlipayAccountResponses = {
    201: AlipayAccountEnvelope;
};
export type CreateAlipayAccountResponse = CreateAlipayAccountResponses[keyof CreateAlipayAccountResponses];
export type DeleteAlipayAccountData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}';
};
export type DeleteAlipayAccountErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type DeleteAlipayAccountError = DeleteAlipayAccountErrors[keyof DeleteAlipayAccountErrors];
export type DeleteAlipayAccountResponses = {
    204: void;
};
export type DeleteAlipayAccountResponse = DeleteAlipayAccountResponses[keyof DeleteAlipayAccountResponses];
export type GetAlipayAccountData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}';
};
export type GetAlipayAccountErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetAlipayAccountError = GetAlipayAccountErrors[keyof GetAlipayAccountErrors];
export type GetAlipayAccountResponses = {
    200: AlipayAccountEnvelope;
};
export type GetAlipayAccountResponse = GetAlipayAccountResponses[keyof GetAlipayAccountResponses];
export type UpdateAlipayAccountData = {
    body: UpdateAlipayAccountRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}';
};
export type UpdateAlipayAccountErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateAlipayAccountError = UpdateAlipayAccountErrors[keyof UpdateAlipayAccountErrors];
export type UpdateAlipayAccountResponses = {
    200: AlipayAccountEnvelope;
};
export type UpdateAlipayAccountResponse = UpdateAlipayAccountResponses[keyof UpdateAlipayAccountResponses];
export type CheckAlipayAccountData = {
    body: EmptyObjectRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}/check';
};
export type CheckAlipayAccountErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type CheckAlipayAccountError = CheckAlipayAccountErrors[keyof CheckAlipayAccountErrors];
export type CheckAlipayAccountResponses = {
    200: AlipayAccountCheckEnvelope;
};
export type CheckAlipayAccountResponse = CheckAlipayAccountResponses[keyof CheckAlipayAccountResponses];
export type GenerateAlipayAccountApplicationKeyData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}/application-key';
};
export type GenerateAlipayAccountApplicationKeyErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GenerateAlipayAccountApplicationKeyError = GenerateAlipayAccountApplicationKeyErrors[keyof GenerateAlipayAccountApplicationKeyErrors];
export type GenerateAlipayAccountApplicationKeyResponses = {
    200: AlipayAccountEnvelope;
};
export type GenerateAlipayAccountApplicationKeyResponse = GenerateAlipayAccountApplicationKeyResponses[keyof GenerateAlipayAccountApplicationKeyResponses];
export type RegenerateAlipayAccountApplicationKeyData = {
    body: RegenerateProviderApplicationKeyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}/application-key/regenerate';
};
export type RegenerateAlipayAccountApplicationKeyErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RegenerateAlipayAccountApplicationKeyError = RegenerateAlipayAccountApplicationKeyErrors[keyof RegenerateAlipayAccountApplicationKeyErrors];
export type RegenerateAlipayAccountApplicationKeyResponses = {
    200: AlipayAccountEnvelope;
};
export type RegenerateAlipayAccountApplicationKeyResponse = RegenerateAlipayAccountApplicationKeyResponses[keyof RegenerateAlipayAccountApplicationKeyResponses];
export type ActivateAlipayAccountApplicationKeyData = {
    body: ActivateProviderApplicationKeyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}/application-key/activate';
};
export type ActivateAlipayAccountApplicationKeyErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ActivateAlipayAccountApplicationKeyError = ActivateAlipayAccountApplicationKeyErrors[keyof ActivateAlipayAccountApplicationKeyErrors];
export type ActivateAlipayAccountApplicationKeyResponses = {
    200: AlipayAccountEnvelope;
};
export type ActivateAlipayAccountApplicationKeyResponse = ActivateAlipayAccountApplicationKeyResponses[keyof ActivateAlipayAccountApplicationKeyResponses];
export type DiscardAlipayAccountApplicationKeyData = {
    body: ApplicationKeyChangeActionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        accountId: string;
    };
    query?: never;
    url: '/api/admin/v1/alipay-accounts/{accountId}/application-key/discard';
};
export type DiscardAlipayAccountApplicationKeyErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type DiscardAlipayAccountApplicationKeyError = DiscardAlipayAccountApplicationKeyErrors[keyof DiscardAlipayAccountApplicationKeyErrors];
export type DiscardAlipayAccountApplicationKeyResponses = {
    200: AlipayAccountEnvelope;
};
export type DiscardAlipayAccountApplicationKeyResponse = DiscardAlipayAccountApplicationKeyResponses[keyof DiscardAlipayAccountApplicationKeyResponses];
export type SetupAdministratorData = {
    body: AdminSetupRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/setup';
};
export type SetupAdministratorErrors = {
    400: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SetupAdministratorError = SetupAdministratorErrors[keyof SetupAdministratorErrors];
export type SetupAdministratorResponses = {
    204: void;
};
export type SetupAdministratorResponse = SetupAdministratorResponses[keyof SetupAdministratorResponses];
export type LoginAdministratorData = {
    body: AdminLoginRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/session/login';
};
export type LoginAdministratorErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type LoginAdministratorError = LoginAdministratorErrors[keyof LoginAdministratorErrors];
export type LoginAdministratorResponses = {
    200: AdminLoginEnvelope;
};
export type LoginAdministratorResponse = LoginAdministratorResponses[keyof LoginAdministratorResponses];
export type GetAdministratorSessionData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/session';
};
export type GetAdministratorSessionErrors = {
    401: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetAdministratorSessionError = GetAdministratorSessionErrors[keyof GetAdministratorSessionErrors];
export type GetAdministratorSessionResponses = {
    200: AdminSessionEnvelope;
};
export type GetAdministratorSessionResponse = GetAdministratorSessionResponses[keyof GetAdministratorSessionResponses];
export type ListAdministratorSessionsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/sessions';
};
export type ListAdministratorSessionsErrors = {
    401: ErrorEnvelope;
};
export type ListAdministratorSessionsError = ListAdministratorSessionsErrors[keyof ListAdministratorSessionsErrors];
export type ListAdministratorSessionsResponses = {
    200: AdminLoginSessionListEnvelope;
};
export type ListAdministratorSessionsResponse = ListAdministratorSessionsResponses[keyof ListAdministratorSessionsResponses];
export type GetAdministratorSystemStatusData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/system/status';
};
export type GetAdministratorSystemStatusErrors = {
    401: ErrorEnvelope;
    429: ErrorEnvelope;
};
export type GetAdministratorSystemStatusError = GetAdministratorSystemStatusErrors[keyof GetAdministratorSystemStatusErrors];
export type GetAdministratorSystemStatusResponses = {
    200: SystemStatusEnvelope;
};
export type GetAdministratorSystemStatusResponse = GetAdministratorSystemStatusResponses[keyof GetAdministratorSystemStatusResponses];
export type ListBackupFilesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/system/backups';
};
export type ListBackupFilesErrors = {
    401: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListBackupFilesError = ListBackupFilesErrors[keyof ListBackupFilesErrors];
export type ListBackupFilesResponses = {
    200: BackupFileListEnvelope;
};
export type ListBackupFilesResponse = ListBackupFilesResponses[keyof ListBackupFilesResponses];
export type DownloadBackupFileData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        name: string;
    };
    query?: {
        expected_sha256?: string;
    };
    url: '/api/admin/v1/system/backups/{name}/download';
};
export type DownloadBackupFileErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type DownloadBackupFileError = DownloadBackupFileErrors[keyof DownloadBackupFileErrors];
export type DownloadBackupFileResponses = {
    200: Blob | File;
};
export type DownloadBackupFileResponse = DownloadBackupFileResponses[keyof DownloadBackupFileResponses];
export type GetMaintenanceStateData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/maintenance/jobs';
};
export type GetMaintenanceStateErrors = {
    401: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetMaintenanceStateError = GetMaintenanceStateErrors[keyof GetMaintenanceStateErrors];
export type GetMaintenanceStateResponses = {
    200: MaintenanceStateEnvelope;
};
export type GetMaintenanceStateResponse = GetMaintenanceStateResponses[keyof GetMaintenanceStateResponses];
export type StartMaintenanceJobData = {
    body: MaintenanceRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/maintenance/jobs';
};
export type StartMaintenanceJobErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type StartMaintenanceJobError = StartMaintenanceJobErrors[keyof StartMaintenanceJobErrors];
export type StartMaintenanceJobResponses = {
    202: MaintenanceJobEnvelope;
};
export type StartMaintenanceJobResponse = StartMaintenanceJobResponses[keyof StartMaintenanceJobResponses];
export type GetMaintenanceJobData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        id: string;
    };
    query?: never;
    url: '/api/admin/v1/maintenance/jobs/{id}';
};
export type GetMaintenanceJobErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetMaintenanceJobError = GetMaintenanceJobErrors[keyof GetMaintenanceJobErrors];
export type GetMaintenanceJobResponses = {
    200: MaintenanceJobEnvelope;
};
export type GetMaintenanceJobResponse = GetMaintenanceJobResponses[keyof GetMaintenanceJobResponses];
export type RequestLedgerScanData = {
    body: {
        alipay_account_id?: string;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/system/ledger/scan';
};
export type RequestLedgerScanErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RequestLedgerScanError = RequestLedgerScanErrors[keyof RequestLedgerScanErrors];
export type RequestLedgerScanResponses = {
    202: LedgerManualScanEnvelope;
};
export type RequestLedgerScanResponse = RequestLedgerScanResponses[keyof RequestLedgerScanResponses];
export type CheckOfficialUpdateData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        channel?: 'stable' | 'prerelease';
        refresh?: boolean;
    };
    url: '/api/admin/v1/system/update';
};
export type CheckOfficialUpdateErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type CheckOfficialUpdateError = CheckOfficialUpdateErrors[keyof CheckOfficialUpdateErrors];
export type CheckOfficialUpdateResponses = {
    200: OfficialUpdateEnvelope;
};
export type CheckOfficialUpdateResponse = CheckOfficialUpdateResponses[keyof CheckOfficialUpdateResponses];
export type GetAdministratorSystemAnalyticsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        api_client_id?: string;
        range?: 7 | 30 | 90;
    };
    url: '/api/admin/v1/system/analytics';
};
export type GetAdministratorSystemAnalyticsErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type GetAdministratorSystemAnalyticsError = GetAdministratorSystemAnalyticsErrors[keyof GetAdministratorSystemAnalyticsErrors];
export type GetAdministratorSystemAnalyticsResponses = {
    200: SystemAnalyticsEnvelope;
};
export type GetAdministratorSystemAnalyticsResponse = GetAdministratorSystemAnalyticsResponses[keyof GetAdministratorSystemAnalyticsResponses];
export type GetAdministratorWorkItemSummaryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        api_client_id?: string;
    };
    url: '/api/admin/v1/work-items/summary';
};
export type GetAdministratorWorkItemSummaryErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
};
export type GetAdministratorWorkItemSummaryError = GetAdministratorWorkItemSummaryErrors[keyof GetAdministratorWorkItemSummaryErrors];
export type GetAdministratorWorkItemSummaryResponses = {
    200: {
        data: {
            total: number;
        };
    };
};
export type GetAdministratorWorkItemSummaryResponse = GetAdministratorWorkItemSummaryResponses[keyof GetAdministratorWorkItemSummaryResponses];
export type ListAdministratorWorkItemsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        api_client_id?: string;
        type?: AdminWorkItemTypeFilter;
        visibility?: 'ACTIVE' | 'IGNORED';
        q?: string;
        sort_by?: 'actionable_at' | 'created_at' | 'ignored_at' | 'priority';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/work-items';
};
export type ListAdministratorWorkItemsErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListAdministratorWorkItemsError = ListAdministratorWorkItemsErrors[keyof ListAdministratorWorkItemsErrors];
export type ListAdministratorWorkItemsResponses = {
    200: AdminWorkItemPageEnvelope;
};
export type ListAdministratorWorkItemsResponse = ListAdministratorWorkItemsResponses[keyof ListAdministratorWorkItemsResponses];
export type IgnoreAllAdministratorWorkItemsData = {
    body: IgnoreAllWorkItemsRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/work-items/actions/ignore-all';
};
export type IgnoreAllAdministratorWorkItemsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type IgnoreAllAdministratorWorkItemsError = IgnoreAllAdministratorWorkItemsErrors[keyof IgnoreAllAdministratorWorkItemsErrors];
export type IgnoreAllAdministratorWorkItemsResponses = {
    200: IgnoreAllWorkItemsEnvelope;
};
export type IgnoreAllAdministratorWorkItemsResponse = IgnoreAllAdministratorWorkItemsResponses[keyof IgnoreAllAdministratorWorkItemsResponses];
export type IgnoreSelectedAdministratorWorkItemsData = {
    body: IgnoreSelectedWorkItemsRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/work-items/actions/ignore-selected';
};
export type IgnoreSelectedAdministratorWorkItemsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type IgnoreSelectedAdministratorWorkItemsError = IgnoreSelectedAdministratorWorkItemsErrors[keyof IgnoreSelectedAdministratorWorkItemsErrors];
export type IgnoreSelectedAdministratorWorkItemsResponses = {
    200: IgnoreSelectedWorkItemsEnvelope;
};
export type IgnoreSelectedAdministratorWorkItemsResponse = IgnoreSelectedAdministratorWorkItemsResponses[keyof IgnoreSelectedAdministratorWorkItemsResponses];
export type RestoreAdministratorWorkItemData = {
    body: AdminOperationRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        type: 'FINANCIAL_EXCEPTION' | 'LEDGER_CONFLICT' | 'NOTIFICATION_FAILURE';
        resourceId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/work-items/{type}/{resourceId}/actions/restore';
};
export type RestoreAdministratorWorkItemErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type RestoreAdministratorWorkItemError = RestoreAdministratorWorkItemErrors[keyof RestoreAdministratorWorkItemErrors];
export type RestoreAdministratorWorkItemResponses = {
    200: RestoreWorkItemEnvelope;
};
export type RestoreAdministratorWorkItemResponse = RestoreAdministratorWorkItemResponses[keyof RestoreAdministratorWorkItemResponses];
export type SetAdministratorRefundMarkData = {
    body: AdminRefundMarkRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/orders/{orderId}/refund-mark';
};
export type SetAdministratorRefundMarkErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SetAdministratorRefundMarkError = SetAdministratorRefundMarkErrors[keyof SetAdministratorRefundMarkErrors];
export type SetAdministratorRefundMarkResponses = {
    200: AdminRefundMarkEnvelope;
};
export type SetAdministratorRefundMarkResponse = SetAdministratorRefundMarkResponses[keyof SetAdministratorRefundMarkResponses];
export type CloseAdministratorOrderData = {
    body: AdminCloseOrderRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/orders/{orderId}/actions/close';
};
export type CloseAdministratorOrderErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type CloseAdministratorOrderError = CloseAdministratorOrderErrors[keyof CloseAdministratorOrderErrors];
export type CloseAdministratorOrderResponses = {
    200: AdminCloseOrderEnvelope;
};
export type CloseAdministratorOrderResponse = CloseAdministratorOrderResponses[keyof CloseAdministratorOrderResponses];
export type LogoutAdministratorSessionData = {
    body: AdminEmptyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/session/logout';
};
export type LogoutAdministratorSessionErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type LogoutAdministratorSessionError = LogoutAdministratorSessionErrors[keyof LogoutAdministratorSessionErrors];
export type LogoutAdministratorSessionResponses = {
    204: void;
};
export type LogoutAdministratorSessionResponse = LogoutAdministratorSessionResponses[keyof LogoutAdministratorSessionResponses];
export type RevokeAdministratorSessionData = {
    body: AdminEmptyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        session_id: string;
    };
    query?: never;
    url: '/api/admin/v1/sessions/{session_id}/revoke';
};
export type RevokeAdministratorSessionErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RevokeAdministratorSessionError = RevokeAdministratorSessionErrors[keyof RevokeAdministratorSessionErrors];
export type RevokeAdministratorSessionResponses = {
    204: void;
};
export type RevokeAdministratorSessionResponse = RevokeAdministratorSessionResponses[keyof RevokeAdministratorSessionResponses];
export type RevokeOtherAdministratorSessionsData = {
    body: AdminEmptyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/sessions/revoke-others';
};
export type RevokeOtherAdministratorSessionsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RevokeOtherAdministratorSessionsError = RevokeOtherAdministratorSessionsErrors[keyof RevokeOtherAdministratorSessionsErrors];
export type RevokeOtherAdministratorSessionsResponses = {
    200: AdminRevokeOthersEnvelope;
};
export type RevokeOtherAdministratorSessionsResponse = RevokeOtherAdministratorSessionsResponses[keyof RevokeOtherAdministratorSessionsResponses];
export type RevokeAllAdministratorSessionsData = {
    body: AdminEmptyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/sessions/revoke-all';
};
export type RevokeAllAdministratorSessionsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RevokeAllAdministratorSessionsError = RevokeAllAdministratorSessionsErrors[keyof RevokeAllAdministratorSessionsErrors];
export type RevokeAllAdministratorSessionsResponses = {
    200: AdminRevokeAllEnvelope;
};
export type RevokeAllAdministratorSessionsResponse = RevokeAllAdministratorSessionsResponses[keyof RevokeAllAdministratorSessionsResponses];
export type ChangeAdministratorPasswordData = {
    body: AdminPasswordChangeRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/password';
};
export type ChangeAdministratorPasswordErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ChangeAdministratorPasswordError = ChangeAdministratorPasswordErrors[keyof ChangeAdministratorPasswordErrors];
export type ChangeAdministratorPasswordResponses = {
    204: void;
};
export type ChangeAdministratorPasswordResponse = ChangeAdministratorPasswordResponses[keyof ChangeAdministratorPasswordResponses];
export type GetRuntimeSettingsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings';
};
export type GetRuntimeSettingsErrors = {
    401: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetRuntimeSettingsError = GetRuntimeSettingsErrors[keyof GetRuntimeSettingsErrors];
export type GetRuntimeSettingsResponses = {
    200: RuntimeSettingsEnvelope;
};
export type GetRuntimeSettingsResponse = GetRuntimeSettingsResponses[keyof GetRuntimeSettingsResponses];
export type CreateAdministratorTestPaymentData = {
    body: AdminTestPaymentRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/test-payments';
};
export type CreateAdministratorTestPaymentErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type CreateAdministratorTestPaymentError = CreateAdministratorTestPaymentErrors[keyof CreateAdministratorTestPaymentErrors];
export type CreateAdministratorTestPaymentResponses = {
    200: AdminTestPaymentOrderEnvelope;
    201: AdminTestPaymentOrderEnvelope;
};
export type CreateAdministratorTestPaymentResponse = CreateAdministratorTestPaymentResponses[keyof CreateAdministratorTestPaymentResponses];
export type UpdateAdvancedSettingsData = {
    body: AdvancedSettingsRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/advanced';
};
export type UpdateAdvancedSettingsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateAdvancedSettingsError = UpdateAdvancedSettingsErrors[keyof UpdateAdvancedSettingsErrors];
export type UpdateAdvancedSettingsResponses = {
    200: RuntimeSettingsEnvelope;
};
export type UpdateAdvancedSettingsResponse = UpdateAdvancedSettingsResponses[keyof UpdateAdvancedSettingsResponses];
export type GetAdminAccessSettingsData = {
    body?: never;
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/admin-access';
};
export type GetAdminAccessSettingsErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
};
export type GetAdminAccessSettingsError = GetAdminAccessSettingsErrors[keyof GetAdminAccessSettingsErrors];
export type GetAdminAccessSettingsResponses = {
    200: AdminAccessEnvelope;
};
export type GetAdminAccessSettingsResponse = GetAdminAccessSettingsResponses[keyof GetAdminAccessSettingsResponses];
export type UpdateAdminAccessSettingsData = {
    body: AdminAccessRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/admin-access';
};
export type UpdateAdminAccessSettingsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateAdminAccessSettingsError = UpdateAdminAccessSettingsErrors[keyof UpdateAdminAccessSettingsErrors];
export type UpdateAdminAccessSettingsResponses = {
    200: RuntimeSettingsEnvelope;
};
export type UpdateAdminAccessSettingsResponse = UpdateAdminAccessSettingsResponses[keyof UpdateAdminAccessSettingsResponses];
export type UpdateDisplaySettingsData = {
    body: DisplaySettingsRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/display';
};
export type UpdateDisplaySettingsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateDisplaySettingsError = UpdateDisplaySettingsErrors[keyof UpdateDisplaySettingsErrors];
export type UpdateDisplaySettingsResponses = {
    200: RuntimeSettingsEnvelope;
};
export type UpdateDisplaySettingsResponse = UpdateDisplaySettingsResponses[keyof UpdateDisplaySettingsResponses];
export type UpdateBackupSettingsData = {
    body: BackupSettingsRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/backup';
};
export type UpdateBackupSettingsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateBackupSettingsError = UpdateBackupSettingsErrors[keyof UpdateBackupSettingsErrors];
export type UpdateBackupSettingsResponses = {
    200: RuntimeSettingsEnvelope;
};
export type UpdateBackupSettingsResponse = UpdateBackupSettingsResponses[keyof UpdateBackupSettingsResponses];
export type ExportAdministratorOrdersData = {
    body: {
        api_client_id?: string;
        api_client_ids?: Array<string>;
        alipay_account_id?: string;
        created_from: string;
        created_to: string;
        q?: string;
        sort_by?: 'created_at' | 'payable_amount_cents' | 'received_amount_cents';
        sort_order?: 'asc' | 'desc';
        payment_status?: PaymentStatus;
        checkout_status?: CheckoutStatus;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/orders/export';
};
export type ExportAdministratorOrdersErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ExportAdministratorOrdersError = ExportAdministratorOrdersErrors[keyof ExportAdministratorOrdersErrors];
export type ExportAdministratorOrdersResponses = {
    200: string;
};
export type ExportAdministratorOrdersResponse = ExportAdministratorOrdersResponses[keyof ExportAdministratorOrdersResponses];
export type ListAdministratorOrdersData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        alipay_account_id?: string;
        api_client_id?: string;
        created_from?: string;
        created_to?: string;
        checkout_status?: CheckoutStatus;
        payment_status?: PaymentStatus;
        q?: string;
        sort_by?: 'created_at' | 'payable_amount_cents' | 'received_amount_cents';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/orders';
};
export type ListAdministratorOrdersErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListAdministratorOrdersError = ListAdministratorOrdersErrors[keyof ListAdministratorOrdersErrors];
export type ListAdministratorOrdersResponses = {
    200: AdminOrderPageEnvelope;
};
export type ListAdministratorOrdersResponse = ListAdministratorOrdersResponses[keyof ListAdministratorOrdersResponses];
export type GetAdministratorOrderData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/orders/{orderId}';
};
export type GetAdministratorOrderErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetAdministratorOrderError = GetAdministratorOrderErrors[keyof GetAdministratorOrderErrors];
export type GetAdministratorOrderResponses = {
    200: AdminOrderDetailEnvelope;
};
export type GetAdministratorOrderResponse = GetAdministratorOrderResponses[keyof GetAdministratorOrderResponses];
export type OpenAdministratorOrderCheckoutData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/orders/{orderId}/checkout';
};
export type OpenAdministratorOrderCheckoutErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type OpenAdministratorOrderCheckoutError = OpenAdministratorOrderCheckoutErrors[keyof OpenAdministratorOrderCheckoutErrors];
export type ListAdministratorOrderWebhookDeliveriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        orderId: ResourceId;
    };
    query?: {
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/orders/{orderId}/notifications/deliveries';
};
export type ListAdministratorOrderWebhookDeliveriesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListAdministratorOrderWebhookDeliveriesError = ListAdministratorOrderWebhookDeliveriesErrors[keyof ListAdministratorOrderWebhookDeliveriesErrors];
export type ListAdministratorOrderWebhookDeliveriesResponses = {
    200: OrderWebhookDeliveryPageEnvelope;
};
export type ListAdministratorOrderWebhookDeliveriesResponse = ListAdministratorOrderWebhookDeliveriesResponses[keyof ListAdministratorOrderWebhookDeliveriesResponses];
export type ListLedgerConflictsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        provider_account_key?: string;
        status?: 'OPEN' | 'RESOLVED' | 'IGNORED' | 'ALL';
        q?: string;
        sort_by?: 'created_at' | 'external_event_id';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/ledger/conflicts';
};
export type ListLedgerConflictsErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListLedgerConflictsError = ListLedgerConflictsErrors[keyof ListLedgerConflictsErrors];
export type ListLedgerConflictsResponses = {
    200: LedgerConflictPageEnvelope;
};
export type ListLedgerConflictsResponse = ListLedgerConflictsResponses[keyof ListLedgerConflictsResponses];
export type GetLedgerConflictData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        conflictId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/ledger/conflicts/{conflictId}';
};
export type GetLedgerConflictErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetLedgerConflictError = GetLedgerConflictErrors[keyof GetLedgerConflictErrors];
export type GetLedgerConflictResponses = {
    200: LedgerConflictDetailEnvelope;
};
export type GetLedgerConflictResponse = GetLedgerConflictResponses[keyof GetLedgerConflictResponses];
export type ResolveLedgerConflictData = {
    body: LedgerConflictResolutionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        conflictId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/ledger/conflicts/{conflictId}/actions/resolve';
};
export type ResolveLedgerConflictErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ResolveLedgerConflictError = ResolveLedgerConflictErrors[keyof ResolveLedgerConflictErrors];
export type ResolveLedgerConflictResponses = {
    200: LedgerConflictResolutionEnvelope;
    201: LedgerConflictResolutionEnvelope;
};
export type ResolveLedgerConflictResponse = ResolveLedgerConflictResponses[keyof ResolveLedgerConflictResponses];
export type GetReconciliationCandidateData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        candidateId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/reconciliation/candidates/{candidateId}';
};
export type GetReconciliationCandidateErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetReconciliationCandidateError = GetReconciliationCandidateErrors[keyof GetReconciliationCandidateErrors];
export type GetReconciliationCandidateResponses = {
    200: MatchCandidateEnvelope;
};
export type GetReconciliationCandidateResponse = GetReconciliationCandidateResponses[keyof GetReconciliationCandidateResponses];
export type ListAdministratorLedgerEntriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        alipay_account_id?: string;
        q?: string;
        direction?: 'CREDIT' | 'DEBIT';
        state?: AdminLedgerEntryState;
        association_status?: 'UNMATCHED' | 'MATCHED' | 'MULTIPLE';
        has_reversals?: boolean;
        associated_from?: string;
        associated_to?: string;
        occurred_from?: string;
        occurred_to?: string;
        min_amount_cents?: number;
        max_amount_cents?: number;
        sort_by?: 'occurred_at' | 'associated_at' | 'handled_at' | 'amount_cents' | 'event_sequence';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/ledger/entries';
};
export type ListAdministratorLedgerEntriesErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type ListAdministratorLedgerEntriesError = ListAdministratorLedgerEntriesErrors[keyof ListAdministratorLedgerEntriesErrors];
export type ListAdministratorLedgerEntriesResponses = {
    200: AdminLedgerPageEnvelope;
};
export type ListAdministratorLedgerEntriesResponse = ListAdministratorLedgerEntriesResponses[keyof ListAdministratorLedgerEntriesResponses];
export type GetAdministratorLedgerEntryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        ledgerEntryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/ledger/entries/{ledgerEntryId}';
};
export type GetAdministratorLedgerEntryErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type GetAdministratorLedgerEntryError = GetAdministratorLedgerEntryErrors[keyof GetAdministratorLedgerEntryErrors];
export type GetAdministratorLedgerEntryResponses = {
    200: AdminLedgerDetailEnvelope;
};
export type GetAdministratorLedgerEntryResponse = GetAdministratorLedgerEntryResponses[keyof GetAdministratorLedgerEntryResponses];
export type GetReconciliationLedgerEntryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        ledgerEntryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/reconciliation/ledger-entries/{ledgerEntryId}';
};
export type GetReconciliationLedgerEntryErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetReconciliationLedgerEntryError = GetReconciliationLedgerEntryErrors[keyof GetReconciliationLedgerEntryErrors];
export type GetReconciliationLedgerEntryResponses = {
    200: ReconciliationLedgerEntryEnvelope;
};
export type GetReconciliationLedgerEntryResponse = GetReconciliationLedgerEntryResponses[keyof GetReconciliationLedgerEntryResponses];
export type ListLedgerEntryCandidatesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        ledgerEntryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/reconciliation/ledger-entries/{ledgerEntryId}/candidates';
};
export type ListLedgerEntryCandidatesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListLedgerEntryCandidatesError = ListLedgerEntryCandidatesErrors[keyof ListLedgerEntryCandidatesErrors];
export type ListLedgerEntryCandidatesResponses = {
    200: MatchCandidateListEnvelope;
};
export type ListLedgerEntryCandidatesResponse = ListLedgerEntryCandidatesResponses[keyof ListLedgerEntryCandidatesResponses];
export type ListPaymentMatchesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        status?: 'SETTLED' | 'REVERSED';
        q?: string;
        sort_by?: 'event_sequence' | 'created_at' | 'amount_cents';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/reconciliation/matches';
};
export type ListPaymentMatchesErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListPaymentMatchesError = ListPaymentMatchesErrors[keyof ListPaymentMatchesErrors];
export type ListPaymentMatchesResponses = {
    200: PaymentMatchPageEnvelope;
};
export type ListPaymentMatchesResponse = ListPaymentMatchesResponses[keyof ListPaymentMatchesResponses];
export type GetPaymentMatchData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        paymentMatchId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/reconciliation/matches/{paymentMatchId}';
};
export type GetPaymentMatchErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetPaymentMatchError = GetPaymentMatchErrors[keyof GetPaymentMatchErrors];
export type GetPaymentMatchResponses = {
    200: PaymentMatchEnvelope;
};
export type GetPaymentMatchResponse = GetPaymentMatchResponses[keyof GetPaymentMatchResponses];
export type ListOpenFinancialExceptionsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        provider_account_key?: string;
        q?: string;
        sort_by?: 'created_at';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/reconciliation/exceptions';
};
export type ListOpenFinancialExceptionsErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListOpenFinancialExceptionsError = ListOpenFinancialExceptionsErrors[keyof ListOpenFinancialExceptionsErrors];
export type ListOpenFinancialExceptionsResponses = {
    200: FinancialExceptionPageEnvelope;
};
export type ListOpenFinancialExceptionsResponse = ListOpenFinancialExceptionsResponses[keyof ListOpenFinancialExceptionsResponses];
export type GetFinancialExceptionData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        exceptionId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/reconciliation/exceptions/{exceptionId}';
};
export type GetFinancialExceptionErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetFinancialExceptionError = GetFinancialExceptionErrors[keyof GetFinancialExceptionErrors];
export type GetFinancialExceptionResponses = {
    200: FinancialExceptionEnvelope;
};
export type GetFinancialExceptionResponse = GetFinancialExceptionResponses[keyof GetFinancialExceptionResponses];
export type ReversePaymentSettlementData = {
    body: FinancialDecision;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        paymentMatchId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/reconciliation/matches/{paymentMatchId}/actions/reverse';
};
export type ReversePaymentSettlementErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ReversePaymentSettlementError = ReversePaymentSettlementErrors[keyof ReversePaymentSettlementErrors];
export type ReversePaymentSettlementResponses = {
    200: FinancialDecisionEnvelope;
};
export type ReversePaymentSettlementResponse = ReversePaymentSettlementResponses[keyof ReversePaymentSettlementResponses];
export type ListManualSettlementOrdersData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        ledger_entry_id?: string;
        q?: string;
        view?: 'recommended' | 'all';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/reconciliation/settlements/manual/orders';
};
export type ListManualSettlementOrdersErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListManualSettlementOrdersError = ListManualSettlementOrdersErrors[keyof ListManualSettlementOrdersErrors];
export type ListManualSettlementOrdersResponses = {
    200: {
        data: Array<ManualSettlementOrderCandidate>;
        page: ManualSettlementPageInfo;
    };
};
export type ListManualSettlementOrdersResponse = ListManualSettlementOrdersResponses[keyof ListManualSettlementOrdersResponses];
export type ListManualSettlementLedgerEntriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query: {
        order_id: string;
        q?: string;
        view?: 'recommended' | 'all';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/reconciliation/settlements/manual/ledger-entries';
};
export type ListManualSettlementLedgerEntriesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListManualSettlementLedgerEntriesError = ListManualSettlementLedgerEntriesErrors[keyof ListManualSettlementLedgerEntriesErrors];
export type ListManualSettlementLedgerEntriesResponses = {
    200: {
        data: Array<ManualSettlementLedgerCandidate>;
        page: ManualSettlementPageInfo;
    };
};
export type ListManualSettlementLedgerEntriesResponse = ListManualSettlementLedgerEntriesResponses[keyof ListManualSettlementLedgerEntriesResponses];
export type CreateManualSettlementData = {
    body: ManualSettlement;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/reconciliation/settlements/manual';
};
export type CreateManualSettlementErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type CreateManualSettlementError = CreateManualSettlementErrors[keyof CreateManualSettlementErrors];
export type CreateManualSettlementResponses = {
    200: FinancialDecisionEnvelope;
};
export type CreateManualSettlementResponse = CreateManualSettlementResponses[keyof CreateManualSettlementResponses];
export type ListWebhookDeliveriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        api_client_id?: string;
        created_from?: string;
        created_to?: string;
        latest_only?: boolean;
        status?: WebhookDeliveryStatus;
        q?: string;
        sort_by?: 'created_at' | 'attempt_count' | 'next_attempt_at';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/webhooks/deliveries';
};
export type ListWebhookDeliveriesErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListWebhookDeliveriesError = ListWebhookDeliveriesErrors[keyof ListWebhookDeliveriesErrors];
export type ListWebhookDeliveriesResponses = {
    200: WebhookDeliveryPageEnvelope;
};
export type ListWebhookDeliveriesResponse = ListWebhookDeliveriesResponses[keyof ListWebhookDeliveriesResponses];
export type GetWebhookDeliveryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/webhooks/deliveries/{deliveryId}';
};
export type GetWebhookDeliveryErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetWebhookDeliveryError = GetWebhookDeliveryErrors[keyof GetWebhookDeliveryErrors];
export type GetWebhookDeliveryResponses = {
    200: WebhookDeliveryDetailEnvelope;
};
export type GetWebhookDeliveryResponse = GetWebhookDeliveryResponses[keyof GetWebhookDeliveryResponses];
export type ListWebhookDeliveryAttemptsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/webhooks/deliveries/{deliveryId}/attempts';
};
export type ListWebhookDeliveryAttemptsErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListWebhookDeliveryAttemptsError = ListWebhookDeliveryAttemptsErrors[keyof ListWebhookDeliveryAttemptsErrors];
export type ListWebhookDeliveryAttemptsResponses = {
    200: WebhookAttemptListEnvelope;
};
export type ListWebhookDeliveryAttemptsResponse = ListWebhookDeliveryAttemptsResponses[keyof ListWebhookDeliveryAttemptsResponses];
export type RedeliverWebhookDeliveryData = {
    body: WebhookRedeliveryRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/webhooks/deliveries/{deliveryId}/actions/redeliver';
};
export type RedeliverWebhookDeliveryErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RedeliverWebhookDeliveryError = RedeliverWebhookDeliveryErrors[keyof RedeliverWebhookDeliveryErrors];
export type RedeliverWebhookDeliveryResponses = {
    200: WebhookRedeliveryEnvelope;
    201: WebhookRedeliveryEnvelope;
};
export type RedeliverWebhookDeliveryResponse = RedeliverWebhookDeliveryResponses[keyof RedeliverWebhookDeliveryResponses];
export type RetryWebhookDeliveryData = {
    body: WebhookRetryRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/webhooks/deliveries/{deliveryId}/actions/retry';
};
export type RetryWebhookDeliveryErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RetryWebhookDeliveryError = RetryWebhookDeliveryErrors[keyof RetryWebhookDeliveryErrors];
export type RetryWebhookDeliveryResponses = {
    202: WebhookRetryEnvelope;
};
export type RetryWebhookDeliveryResponse = RetryWebhookDeliveryResponses[keyof RetryWebhookDeliveryResponses];
export type BatchRetryWebhookDeliveriesData = {
    body: WebhookBatchRetryRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/webhooks/deliveries/actions/batch-retry';
};
export type BatchRetryWebhookDeliveriesErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type BatchRetryWebhookDeliveriesError = BatchRetryWebhookDeliveriesErrors[keyof BatchRetryWebhookDeliveriesErrors];
export type BatchRetryWebhookDeliveriesResponses = {
    202: WebhookBatchRetryEnvelope;
};
export type BatchRetryWebhookDeliveriesResponse = BatchRetryWebhookDeliveriesResponses[keyof BatchRetryWebhookDeliveriesResponses];
export type BatchRedeliverWebhookDeliveriesData = {
    body: WebhookBatchRedeliverRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/webhooks/deliveries/actions/batch-redeliver';
};
export type BatchRedeliverWebhookDeliveriesErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type BatchRedeliverWebhookDeliveriesError = BatchRedeliverWebhookDeliveriesErrors[keyof BatchRedeliverWebhookDeliveriesErrors];
export type BatchRedeliverWebhookDeliveriesResponses = {
    200: WebhookBatchRedeliverEnvelope;
    201: WebhookBatchRedeliverEnvelope;
};
export type BatchRedeliverWebhookDeliveriesResponse = BatchRedeliverWebhookDeliveriesResponses[keyof BatchRedeliverWebhookDeliveriesResponses];
export type ListSitesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: {
        after?: string;
        limit?: number;
        q?: string;
    };
    url: '/api/admin/v1/sites';
};
export type ListSitesErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ListSitesError = ListSitesErrors[keyof ListSitesErrors];
export type ListSitesResponses = {
    200: SiteListEnvelope;
};
export type ListSitesResponse = ListSitesResponses[keyof ListSitesResponses];
export type CreateSiteData = {
    body: CreateSiteRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/sites';
};
export type CreateSiteErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type CreateSiteError = CreateSiteErrors[keyof CreateSiteErrors];
export type CreateSiteResponses = {
    201: SiteEnvelope;
};
export type CreateSiteResponse = CreateSiteResponses[keyof CreateSiteResponses];
export type DeleteSiteData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}';
};
export type DeleteSiteErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type DeleteSiteError = DeleteSiteErrors[keyof DeleteSiteErrors];
export type DeleteSiteResponses = {
    204: void;
};
export type DeleteSiteResponse = DeleteSiteResponses[keyof DeleteSiteResponses];
export type GetSiteData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}';
};
export type GetSiteErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetSiteError = GetSiteErrors[keyof GetSiteErrors];
export type GetSiteResponses = {
    200: SiteEnvelope;
};
export type GetSiteResponse = GetSiteResponses[keyof GetSiteResponses];
export type UpdateSiteData = {
    body: UpdateSiteRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}';
};
export type UpdateSiteErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateSiteError = UpdateSiteErrors[keyof UpdateSiteErrors];
export type UpdateSiteResponses = {
    200: SiteEnvelope;
};
export type UpdateSiteResponse = UpdateSiteResponses[keyof UpdateSiteResponses];
export type ChangeSiteClientIdData = {
    body: ChangeSiteClientIdRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/actions/change-client-id';
};
export type ChangeSiteClientIdErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ChangeSiteClientIdError = ChangeSiteClientIdErrors[keyof ChangeSiteClientIdErrors];
export type ChangeSiteClientIdResponses = {
    200: SiteEnvelope;
};
export type ChangeSiteClientIdResponse = ChangeSiteClientIdResponses[keyof ChangeSiteClientIdResponses];
export type ListCheckoutThemesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/checkout-themes';
};
export type ListCheckoutThemesErrors = {
    401: ErrorEnvelope;
};
export type ListCheckoutThemesError = ListCheckoutThemesErrors[keyof ListCheckoutThemesErrors];
export type ListCheckoutThemesResponses = {
    200: CheckoutThemeListEnvelope;
};
export type ListCheckoutThemesResponse = ListCheckoutThemesResponses[keyof ListCheckoutThemesResponses];
export type CreateCheckoutThemeData = {
    body: CreateCheckoutThemeRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/checkout-themes';
};
export type CreateCheckoutThemeErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type CreateCheckoutThemeError = CreateCheckoutThemeErrors[keyof CreateCheckoutThemeErrors];
export type CreateCheckoutThemeResponses = {
    201: CheckoutThemeEnvelope;
};
export type CreateCheckoutThemeResponse = CreateCheckoutThemeResponses[keyof CreateCheckoutThemeResponses];
export type DeleteCheckoutThemeData = {
    body: {
        revision: number;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        themeId: string;
    };
    query?: never;
    url: '/api/admin/v1/checkout-themes/{themeId}';
};
export type DeleteCheckoutThemeErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
};
export type DeleteCheckoutThemeError = DeleteCheckoutThemeErrors[keyof DeleteCheckoutThemeErrors];
export type DeleteCheckoutThemeResponses = {
    200: CheckoutThemeDeleteEnvelope;
};
export type DeleteCheckoutThemeResponse = DeleteCheckoutThemeResponses[keyof DeleteCheckoutThemeResponses];
export type GetCheckoutThemeData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        themeId: string;
    };
    query?: never;
    url: '/api/admin/v1/checkout-themes/{themeId}';
};
export type GetCheckoutThemeErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
};
export type GetCheckoutThemeError = GetCheckoutThemeErrors[keyof GetCheckoutThemeErrors];
export type GetCheckoutThemeResponses = {
    200: CheckoutThemeEnvelope;
};
export type GetCheckoutThemeResponse = GetCheckoutThemeResponses[keyof GetCheckoutThemeResponses];
export type UpdateCheckoutThemeData = {
    body: UpdateCheckoutThemeRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        themeId: string;
    };
    query?: never;
    url: '/api/admin/v1/checkout-themes/{themeId}';
};
export type UpdateCheckoutThemeErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type UpdateCheckoutThemeError = UpdateCheckoutThemeErrors[keyof UpdateCheckoutThemeErrors];
export type UpdateCheckoutThemeResponses = {
    200: CheckoutThemeMutationEnvelope;
};
export type UpdateCheckoutThemeResponse = UpdateCheckoutThemeResponses[keyof UpdateCheckoutThemeResponses];
export type PreviewCheckoutThemeSyncData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        themeId: string;
    };
    query?: never;
    url: '/api/admin/v1/checkout-themes/{themeId}/sync-preview';
};
export type PreviewCheckoutThemeSyncErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
};
export type PreviewCheckoutThemeSyncError = PreviewCheckoutThemeSyncErrors[keyof PreviewCheckoutThemeSyncErrors];
export type PreviewCheckoutThemeSyncResponses = {
    200: CheckoutThemeSyncPreviewEnvelope;
};
export type PreviewCheckoutThemeSyncResponse = PreviewCheckoutThemeSyncResponses[keyof PreviewCheckoutThemeSyncResponses];
export type SyncCheckoutThemeData = {
    body: {
        revision: number;
        preview_token: string;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        themeId: string;
    };
    query?: never;
    url: '/api/admin/v1/checkout-themes/{themeId}/sync';
};
export type SyncCheckoutThemeErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
};
export type SyncCheckoutThemeError = SyncCheckoutThemeErrors[keyof SyncCheckoutThemeErrors];
export type SyncCheckoutThemeResponses = {
    200: CheckoutThemeMutationEnvelope;
};
export type SyncCheckoutThemeResponse = SyncCheckoutThemeResponses[keyof SyncCheckoutThemeResponses];
export type GetAdminCheckoutAssetVersionsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        ownerType: 'site' | 'theme' | 'defaults';
        ownerId: string;
    };
    query?: never;
    url: '/api/admin/v1/checkout-assets/{ownerType}/{ownerId}';
};
export type GetAdminCheckoutAssetVersionsErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
};
export type GetAdminCheckoutAssetVersionsError = GetAdminCheckoutAssetVersionsErrors[keyof GetAdminCheckoutAssetVersionsErrors];
export type GetAdminCheckoutAssetVersionsResponses = {
    200: CheckoutAssetVersionsEnvelope;
};
export type GetAdminCheckoutAssetVersionsResponse = GetAdminCheckoutAssetVersionsResponses[keyof GetAdminCheckoutAssetVersionsResponses];
export type DeleteAdminCheckoutAssetData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        ownerType: 'site' | 'theme' | 'defaults';
        ownerId: string;
        kind: 'banner' | 'background' | 'support_qr';
    };
    query: {
        expected_version: string;
    };
    url: '/api/admin/v1/checkout-assets/{ownerType}/{ownerId}/{kind}';
};
export type DeleteAdminCheckoutAssetErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type DeleteAdminCheckoutAssetError = DeleteAdminCheckoutAssetErrors[keyof DeleteAdminCheckoutAssetErrors];
export type DeleteAdminCheckoutAssetResponses = {
    204: void;
};
export type DeleteAdminCheckoutAssetResponse = DeleteAdminCheckoutAssetResponses[keyof DeleteAdminCheckoutAssetResponses];
export type GetAdminCheckoutAssetData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        ownerType: 'site' | 'theme' | 'defaults';
        ownerId: string;
        kind: 'banner' | 'background' | 'support_qr';
    };
    query?: {
        v?: string;
    };
    url: '/api/admin/v1/checkout-assets/{ownerType}/{ownerId}/{kind}';
};
export type GetAdminCheckoutAssetErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
};
export type GetAdminCheckoutAssetError = GetAdminCheckoutAssetErrors[keyof GetAdminCheckoutAssetErrors];
export type GetAdminCheckoutAssetResponses = {
    200: Blob | File;
};
export type GetAdminCheckoutAssetResponse = GetAdminCheckoutAssetResponses[keyof GetAdminCheckoutAssetResponses];
export type UploadAdminCheckoutAssetData = {
    body: Blob | File;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        ownerType: 'site' | 'theme' | 'defaults';
        ownerId: string;
        kind: 'banner' | 'background' | 'support_qr';
    };
    query: {
        expected_version: string;
    };
    url: '/api/admin/v1/checkout-assets/{ownerType}/{ownerId}/{kind}';
};
export type UploadAdminCheckoutAssetErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type UploadAdminCheckoutAssetError = UploadAdminCheckoutAssetErrors[keyof UploadAdminCheckoutAssetErrors];
export type UploadAdminCheckoutAssetResponses = {
    200: CheckoutAssetMetadataEnvelope;
};
export type UploadAdminCheckoutAssetResponse = UploadAdminCheckoutAssetResponses[keyof UploadAdminCheckoutAssetResponses];
export type GetSiteDefaultsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/site-defaults';
};
export type GetSiteDefaultsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetSiteDefaultsError = GetSiteDefaultsErrors[keyof GetSiteDefaultsErrors];
export type GetSiteDefaultsResponses = {
    200: SiteDefaultsEnvelope;
};
export type GetSiteDefaultsResponse = GetSiteDefaultsResponses[keyof GetSiteDefaultsResponses];
export type UpdateSiteDefaultsData = {
    body: UpdateSiteDefaultsRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/site-defaults';
};
export type UpdateSiteDefaultsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateSiteDefaultsError = UpdateSiteDefaultsErrors[keyof UpdateSiteDefaultsErrors];
export type UpdateSiteDefaultsResponses = {
    200: SiteDefaultsEnvelope;
};
export type UpdateSiteDefaultsResponse = UpdateSiteDefaultsResponses[keyof UpdateSiteDefaultsResponses];
export type GetSiteEpayData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/epay';
};
export type GetSiteEpayErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetSiteEpayError = GetSiteEpayErrors[keyof GetSiteEpayErrors];
export type GetSiteEpayResponses = {
    200: SiteEpayEnvelope;
};
export type GetSiteEpayResponse = GetSiteEpayResponses[keyof GetSiteEpayResponses];
export type UpdateSiteEpayData = {
    body: UpdateSiteEpayRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/epay';
};
export type UpdateSiteEpayErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateSiteEpayError = UpdateSiteEpayErrors[keyof UpdateSiteEpayErrors];
export type UpdateSiteEpayResponses = {
    200: SiteEpayEnvelope;
};
export type UpdateSiteEpayResponse = UpdateSiteEpayResponses[keyof UpdateSiteEpayResponses];
export type ViewSiteEpayV1SecretData = {
    body: EmptyObjectRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/epay_v1/actions/view';
};
export type ViewSiteEpayV1SecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ViewSiteEpayV1SecretError = ViewSiteEpayV1SecretErrors[keyof ViewSiteEpayV1SecretErrors];
export type ViewSiteEpayV1SecretResponses = {
    200: EpaySecretEnvelope;
};
export type ViewSiteEpayV1SecretResponse = ViewSiteEpayV1SecretResponses[keyof ViewSiteEpayV1SecretResponses];
export type RotateSiteEpayV1SecretData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/epay_v1/actions/rotate';
};
export type RotateSiteEpayV1SecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RotateSiteEpayV1SecretError = RotateSiteEpayV1SecretErrors[keyof RotateSiteEpayV1SecretErrors];
export type RotateSiteEpayV1SecretResponses = {
    200: EpaySecretRotationEnvelope;
};
export type RotateSiteEpayV1SecretResponse = RotateSiteEpayV1SecretResponses[keyof RotateSiteEpayV1SecretResponses];
export type ViewSiteEpayMerchantSecretData = {
    body: EmptyObjectRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/epay_merchant/actions/view';
};
export type ViewSiteEpayMerchantSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ViewSiteEpayMerchantSecretError = ViewSiteEpayMerchantSecretErrors[keyof ViewSiteEpayMerchantSecretErrors];
export type ViewSiteEpayMerchantSecretResponses = {
    200: EpaySecretEnvelope;
};
export type ViewSiteEpayMerchantSecretResponse = ViewSiteEpayMerchantSecretResponses[keyof ViewSiteEpayMerchantSecretResponses];
export type RotateSiteEpayMerchantSecretData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/epay_merchant/actions/rotate';
};
export type RotateSiteEpayMerchantSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RotateSiteEpayMerchantSecretError = RotateSiteEpayMerchantSecretErrors[keyof RotateSiteEpayMerchantSecretErrors];
export type RotateSiteEpayMerchantSecretResponses = {
    200: EpaySecretRotationEnvelope;
};
export type RotateSiteEpayMerchantSecretResponse = RotateSiteEpayMerchantSecretResponses[keyof RotateSiteEpayMerchantSecretResponses];
export type ViewSiteEpayPlatformSecretData = {
    body: EmptyObjectRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/epay_platform/actions/view';
};
export type ViewSiteEpayPlatformSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ViewSiteEpayPlatformSecretError = ViewSiteEpayPlatformSecretErrors[keyof ViewSiteEpayPlatformSecretErrors];
export type ViewSiteEpayPlatformSecretResponses = {
    200: EpaySecretEnvelope;
};
export type ViewSiteEpayPlatformSecretResponse = ViewSiteEpayPlatformSecretResponses[keyof ViewSiteEpayPlatformSecretResponses];
export type RotateSiteEpayPlatformSecretData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/epay_platform/actions/rotate';
};
export type RotateSiteEpayPlatformSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RotateSiteEpayPlatformSecretError = RotateSiteEpayPlatformSecretErrors[keyof RotateSiteEpayPlatformSecretErrors];
export type RotateSiteEpayPlatformSecretResponses = {
    200: EpaySecretRotationEnvelope;
};
export type RotateSiteEpayPlatformSecretResponse = RotateSiteEpayPlatformSecretResponses[keyof RotateSiteEpayPlatformSecretResponses];
export type ExportSiteIntegrationData = {
    body: IntegrationExportRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/integration/export';
};
export type ExportSiteIntegrationErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ExportSiteIntegrationError = ExportSiteIntegrationErrors[keyof ExportSiteIntegrationErrors];
export type ExportSiteIntegrationResponses = {
    200: string;
};
export type ExportSiteIntegrationResponse = ExportSiteIntegrationResponses[keyof ExportSiteIntegrationResponses];
export type RotateSiteApiSecretData = {
    body: SiteKeyRotationRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/api_secret/actions/rotate';
};
export type RotateSiteApiSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RotateSiteApiSecretError = RotateSiteApiSecretErrors[keyof RotateSiteApiSecretErrors];
export type RotateSiteApiSecretResponses = {
    200: SiteSecretRotationEnvelope;
};
export type RotateSiteApiSecretResponse = RotateSiteApiSecretResponses[keyof RotateSiteApiSecretResponses];
export type TestSiteWebhookData = {
    body: WebhookDiagnosticRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/actions/test';
};
export type TestSiteWebhookErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type TestSiteWebhookError = TestSiteWebhookErrors[keyof TestSiteWebhookErrors];
export type TestSiteWebhookResponses = {
    200: WebhookDiagnosticEnvelope;
};
export type TestSiteWebhookResponse = TestSiteWebhookResponses[keyof TestSiteWebhookResponses];
export type RevokePreviousSiteApiSecretData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/api_secret/actions/revoke-previous';
};
export type RevokePreviousSiteApiSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RevokePreviousSiteApiSecretError = RevokePreviousSiteApiSecretErrors[keyof RevokePreviousSiteApiSecretErrors];
export type RevokePreviousSiteApiSecretResponses = {
    200: SiteEnvelope;
};
export type RevokePreviousSiteApiSecretResponse = RevokePreviousSiteApiSecretResponses[keyof RevokePreviousSiteApiSecretResponses];
export type ViewSiteApiSecretData = {
    body: EmptyObjectRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/api_secret/actions/view';
};
export type ViewSiteApiSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ViewSiteApiSecretError = ViewSiteApiSecretErrors[keyof ViewSiteApiSecretErrors];
export type ViewSiteApiSecretResponses = {
    200: SiteSecretEnvelope;
};
export type ViewSiteApiSecretResponse = ViewSiteApiSecretResponses[keyof ViewSiteApiSecretResponses];
export type RotateSiteWebhookSecretData = {
    body: SiteKeyRotationRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/webhook_secret/actions/rotate';
};
export type RotateSiteWebhookSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RotateSiteWebhookSecretError = RotateSiteWebhookSecretErrors[keyof RotateSiteWebhookSecretErrors];
export type RotateSiteWebhookSecretResponses = {
    200: SiteSecretRotationEnvelope;
};
export type RotateSiteWebhookSecretResponse = RotateSiteWebhookSecretResponses[keyof RotateSiteWebhookSecretResponses];
export type RevokePreviousSiteWebhookSecretData = {
    body: SettingsRevisionRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/webhook_secret/actions/revoke-previous';
};
export type RevokePreviousSiteWebhookSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type RevokePreviousSiteWebhookSecretError = RevokePreviousSiteWebhookSecretErrors[keyof RevokePreviousSiteWebhookSecretErrors];
export type RevokePreviousSiteWebhookSecretResponses = {
    200: SiteEnvelope;
};
export type RevokePreviousSiteWebhookSecretResponse = RevokePreviousSiteWebhookSecretResponses[keyof RevokePreviousSiteWebhookSecretResponses];
export type ViewSiteWebhookSecretData = {
    body: EmptyObjectRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/secrets/webhook_secret/actions/view';
};
export type ViewSiteWebhookSecretErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type ViewSiteWebhookSecretError = ViewSiteWebhookSecretErrors[keyof ViewSiteWebhookSecretErrors];
export type ViewSiteWebhookSecretResponses = {
    200: SiteSecretEnvelope;
};
export type ViewSiteWebhookSecretResponse = ViewSiteWebhookSecretResponses[keyof ViewSiteWebhookSecretResponses];
export type GetCollectionPolicyData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/collection-policy';
};
export type GetCollectionPolicyErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type GetCollectionPolicyError = GetCollectionPolicyErrors[keyof GetCollectionPolicyErrors];
export type GetCollectionPolicyResponses = {
    200: CollectionPolicyEnvelope;
};
export type GetCollectionPolicyResponse = GetCollectionPolicyResponses[keyof GetCollectionPolicyResponses];
export type UpdateCollectionPolicyData = {
    body: CollectionPolicyRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path?: never;
    query?: never;
    url: '/api/admin/v1/settings/collection-policy';
};
export type UpdateCollectionPolicyErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type UpdateCollectionPolicyError = UpdateCollectionPolicyErrors[keyof UpdateCollectionPolicyErrors];
export type UpdateCollectionPolicyResponses = {
    200: RuntimeSettingsEnvelope;
};
export type UpdateCollectionPolicyResponse = UpdateCollectionPolicyResponses[keyof UpdateCollectionPolicyResponses];
export type SiteGetAdministratorSystemAnalyticsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: {
        range?: 7 | 30 | 90;
    };
    url: '/api/admin/v1/sites/{clientId}/system/analytics';
};
export type SiteGetAdministratorSystemAnalyticsErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SiteGetAdministratorSystemAnalyticsError = SiteGetAdministratorSystemAnalyticsErrors[keyof SiteGetAdministratorSystemAnalyticsErrors];
export type SiteGetAdministratorSystemAnalyticsResponses = {
    200: SystemAnalyticsEnvelope;
};
export type SiteGetAdministratorSystemAnalyticsResponse = SiteGetAdministratorSystemAnalyticsResponses[keyof SiteGetAdministratorSystemAnalyticsResponses];
export type SiteListAdministratorWorkItemsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: {
        type?: AdminWorkItemTypeFilter;
        visibility?: 'ACTIVE' | 'IGNORED';
        q?: string;
        sort_by?: 'actionable_at' | 'created_at' | 'ignored_at' | 'priority';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/work-items';
};
export type SiteListAdministratorWorkItemsErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListAdministratorWorkItemsError = SiteListAdministratorWorkItemsErrors[keyof SiteListAdministratorWorkItemsErrors];
export type SiteListAdministratorWorkItemsResponses = {
    200: AdminWorkItemPageEnvelope;
};
export type SiteListAdministratorWorkItemsResponse = SiteListAdministratorWorkItemsResponses[keyof SiteListAdministratorWorkItemsResponses];
export type SiteGetAdministratorWorkItemSummaryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/work-items/summary';
};
export type SiteGetAdministratorWorkItemSummaryErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
};
export type SiteGetAdministratorWorkItemSummaryError = SiteGetAdministratorWorkItemSummaryErrors[keyof SiteGetAdministratorWorkItemSummaryErrors];
export type SiteGetAdministratorWorkItemSummaryResponses = {
    200: {
        data: {
            total: number;
        };
    };
};
export type SiteGetAdministratorWorkItemSummaryResponse = SiteGetAdministratorWorkItemSummaryResponses[keyof SiteGetAdministratorWorkItemSummaryResponses];
export type SiteIgnoreAllAdministratorWorkItemsData = {
    body: {
        operation_id: ResourceId;
        type: AdminWorkItemTypeFilter;
        resource_id?: ResourceId;
        q?: string;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/work-items/actions/ignore-all';
};
export type SiteIgnoreAllAdministratorWorkItemsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SiteIgnoreAllAdministratorWorkItemsError = SiteIgnoreAllAdministratorWorkItemsErrors[keyof SiteIgnoreAllAdministratorWorkItemsErrors];
export type SiteIgnoreAllAdministratorWorkItemsResponses = {
    200: IgnoreAllWorkItemsEnvelope;
};
export type SiteIgnoreAllAdministratorWorkItemsResponse = SiteIgnoreAllAdministratorWorkItemsResponses[keyof SiteIgnoreAllAdministratorWorkItemsResponses];
export type SiteIgnoreSelectedAdministratorWorkItemsData = {
    body: {
        operation_id: ResourceId;
        items: Array<WorkItemTarget>;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/work-items/actions/ignore-selected';
};
export type SiteIgnoreSelectedAdministratorWorkItemsErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SiteIgnoreSelectedAdministratorWorkItemsError = SiteIgnoreSelectedAdministratorWorkItemsErrors[keyof SiteIgnoreSelectedAdministratorWorkItemsErrors];
export type SiteIgnoreSelectedAdministratorWorkItemsResponses = {
    200: IgnoreSelectedWorkItemsEnvelope;
};
export type SiteIgnoreSelectedAdministratorWorkItemsResponse = SiteIgnoreSelectedAdministratorWorkItemsResponses[keyof SiteIgnoreSelectedAdministratorWorkItemsResponses];
export type SiteRestoreAdministratorWorkItemData = {
    body: AdminOperationRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
        type: 'FINANCIAL_EXCEPTION' | 'LEDGER_CONFLICT' | 'NOTIFICATION_FAILURE';
        resourceId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/work-items/{type}/{resourceId}/actions/restore';
};
export type SiteRestoreAdministratorWorkItemErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SiteRestoreAdministratorWorkItemError = SiteRestoreAdministratorWorkItemErrors[keyof SiteRestoreAdministratorWorkItemErrors];
export type SiteRestoreAdministratorWorkItemResponses = {
    200: RestoreWorkItemEnvelope;
};
export type SiteRestoreAdministratorWorkItemResponse = SiteRestoreAdministratorWorkItemResponses[keyof SiteRestoreAdministratorWorkItemResponses];
export type SiteListAdministratorOrdersData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: {
        alipay_account_id?: string;
        created_from?: string;
        created_to?: string;
        checkout_status?: CheckoutStatus;
        payment_status?: PaymentStatus;
        q?: string;
        sort_by?: 'created_at' | 'payable_amount_cents' | 'received_amount_cents';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/orders';
};
export type SiteListAdministratorOrdersErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListAdministratorOrdersError = SiteListAdministratorOrdersErrors[keyof SiteListAdministratorOrdersErrors];
export type SiteListAdministratorOrdersResponses = {
    200: AdminOrderPageEnvelope;
};
export type SiteListAdministratorOrdersResponse = SiteListAdministratorOrdersResponses[keyof SiteListAdministratorOrdersResponses];
export type SiteExportAdministratorOrdersData = {
    body: {
        alipay_account_id?: string;
        created_from: string;
        created_to: string;
        q?: string;
        sort_by?: 'created_at' | 'payable_amount_cents' | 'received_amount_cents';
        sort_order?: 'asc' | 'desc';
        payment_status?: PaymentStatus;
        checkout_status?: CheckoutStatus;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/orders/export';
};
export type SiteExportAdministratorOrdersErrors = {
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteExportAdministratorOrdersError = SiteExportAdministratorOrdersErrors[keyof SiteExportAdministratorOrdersErrors];
export type SiteExportAdministratorOrdersResponses = {
    200: string;
};
export type SiteExportAdministratorOrdersResponse = SiteExportAdministratorOrdersResponses[keyof SiteExportAdministratorOrdersResponses];
export type SiteCreateAdministratorTestPaymentData = {
    body: {
        test_payment_id: string;
        amount_cents: number;
    };
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/test-payments';
};
export type SiteCreateAdministratorTestPaymentErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteCreateAdministratorTestPaymentError = SiteCreateAdministratorTestPaymentErrors[keyof SiteCreateAdministratorTestPaymentErrors];
export type SiteCreateAdministratorTestPaymentResponses = {
    200: AdminTestPaymentOrderEnvelope;
    201: AdminTestPaymentOrderEnvelope;
};
export type SiteCreateAdministratorTestPaymentResponse = SiteCreateAdministratorTestPaymentResponses[keyof SiteCreateAdministratorTestPaymentResponses];
export type SiteGetAdministratorOrderData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/orders/{orderId}';
};
export type SiteGetAdministratorOrderErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteGetAdministratorOrderError = SiteGetAdministratorOrderErrors[keyof SiteGetAdministratorOrderErrors];
export type SiteGetAdministratorOrderResponses = {
    200: AdminOrderDetailEnvelope;
};
export type SiteGetAdministratorOrderResponse = SiteGetAdministratorOrderResponses[keyof SiteGetAdministratorOrderResponses];
export type SiteOpenAdministratorOrderCheckoutData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/orders/{orderId}/checkout';
};
export type SiteOpenAdministratorOrderCheckoutErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteOpenAdministratorOrderCheckoutError = SiteOpenAdministratorOrderCheckoutErrors[keyof SiteOpenAdministratorOrderCheckoutErrors];
export type SiteListAdministratorOrderWebhookDeliveriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        orderId: ResourceId;
    };
    query?: {
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/orders/{orderId}/notifications/deliveries';
};
export type SiteListAdministratorOrderWebhookDeliveriesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListAdministratorOrderWebhookDeliveriesError = SiteListAdministratorOrderWebhookDeliveriesErrors[keyof SiteListAdministratorOrderWebhookDeliveriesErrors];
export type SiteListAdministratorOrderWebhookDeliveriesResponses = {
    200: OrderWebhookDeliveryPageEnvelope;
};
export type SiteListAdministratorOrderWebhookDeliveriesResponse = SiteListAdministratorOrderWebhookDeliveriesResponses[keyof SiteListAdministratorOrderWebhookDeliveriesResponses];
export type SiteSetAdministratorRefundMarkData = {
    body: AdminRefundMarkRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/orders/{orderId}/refund-mark';
};
export type SiteSetAdministratorRefundMarkErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SiteSetAdministratorRefundMarkError = SiteSetAdministratorRefundMarkErrors[keyof SiteSetAdministratorRefundMarkErrors];
export type SiteSetAdministratorRefundMarkResponses = {
    200: AdminRefundMarkEnvelope;
};
export type SiteSetAdministratorRefundMarkResponse = SiteSetAdministratorRefundMarkResponses[keyof SiteSetAdministratorRefundMarkResponses];
export type SiteCloseAdministratorOrderData = {
    body: AdminCloseOrderRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
        orderId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/orders/{orderId}/actions/close';
};
export type SiteCloseAdministratorOrderErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
};
export type SiteCloseAdministratorOrderError = SiteCloseAdministratorOrderErrors[keyof SiteCloseAdministratorOrderErrors];
export type SiteCloseAdministratorOrderResponses = {
    200: AdminCloseOrderEnvelope;
};
export type SiteCloseAdministratorOrderResponse = SiteCloseAdministratorOrderResponses[keyof SiteCloseAdministratorOrderResponses];
export type SiteListWebhookDeliveriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query?: {
        created_from?: string;
        created_to?: string;
        latest_only?: boolean;
        status?: WebhookDeliveryStatus;
        q?: string;
        sort_by?: 'created_at' | 'attempt_count' | 'next_attempt_at';
        sort_order?: 'asc' | 'desc';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries';
};
export type SiteListWebhookDeliveriesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListWebhookDeliveriesError = SiteListWebhookDeliveriesErrors[keyof SiteListWebhookDeliveriesErrors];
export type SiteListWebhookDeliveriesResponses = {
    200: WebhookDeliveryPageEnvelope;
};
export type SiteListWebhookDeliveriesResponse = SiteListWebhookDeliveriesResponses[keyof SiteListWebhookDeliveriesResponses];
export type SiteGetWebhookDeliveryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries/{deliveryId}';
};
export type SiteGetWebhookDeliveryErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteGetWebhookDeliveryError = SiteGetWebhookDeliveryErrors[keyof SiteGetWebhookDeliveryErrors];
export type SiteGetWebhookDeliveryResponses = {
    200: WebhookDeliveryDetailEnvelope;
};
export type SiteGetWebhookDeliveryResponse = SiteGetWebhookDeliveryResponses[keyof SiteGetWebhookDeliveryResponses];
export type SiteListWebhookDeliveryAttemptsData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries/{deliveryId}/attempts';
};
export type SiteListWebhookDeliveryAttemptsErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListWebhookDeliveryAttemptsError = SiteListWebhookDeliveryAttemptsErrors[keyof SiteListWebhookDeliveryAttemptsErrors];
export type SiteListWebhookDeliveryAttemptsResponses = {
    200: WebhookAttemptListEnvelope;
};
export type SiteListWebhookDeliveryAttemptsResponse = SiteListWebhookDeliveryAttemptsResponses[keyof SiteListWebhookDeliveryAttemptsResponses];
export type SiteRedeliverWebhookDeliveryData = {
    body: WebhookRedeliveryRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries/{deliveryId}/actions/redeliver';
};
export type SiteRedeliverWebhookDeliveryErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteRedeliverWebhookDeliveryError = SiteRedeliverWebhookDeliveryErrors[keyof SiteRedeliverWebhookDeliveryErrors];
export type SiteRedeliverWebhookDeliveryResponses = {
    200: WebhookRedeliveryEnvelope;
    201: WebhookRedeliveryEnvelope;
};
export type SiteRedeliverWebhookDeliveryResponse = SiteRedeliverWebhookDeliveryResponses[keyof SiteRedeliverWebhookDeliveryResponses];
export type SiteRetryWebhookDeliveryData = {
    body: WebhookRetryRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
        deliveryId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries/{deliveryId}/actions/retry';
};
export type SiteRetryWebhookDeliveryErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteRetryWebhookDeliveryError = SiteRetryWebhookDeliveryErrors[keyof SiteRetryWebhookDeliveryErrors];
export type SiteRetryWebhookDeliveryResponses = {
    202: WebhookRetryEnvelope;
};
export type SiteRetryWebhookDeliveryResponse = SiteRetryWebhookDeliveryResponses[keyof SiteRetryWebhookDeliveryResponses];
export type SiteBatchRetryWebhookDeliveriesData = {
    body: WebhookBatchRetryRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries/actions/batch-retry';
};
export type SiteBatchRetryWebhookDeliveriesErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteBatchRetryWebhookDeliveriesError = SiteBatchRetryWebhookDeliveriesErrors[keyof SiteBatchRetryWebhookDeliveriesErrors];
export type SiteBatchRetryWebhookDeliveriesResponses = {
    202: WebhookBatchRetryEnvelope;
};
export type SiteBatchRetryWebhookDeliveriesResponse = SiteBatchRetryWebhookDeliveriesResponses[keyof SiteBatchRetryWebhookDeliveriesResponses];
export type SiteBatchRedeliverWebhookDeliveriesData = {
    body: WebhookBatchRedeliverRequest;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/webhooks/deliveries/actions/batch-redeliver';
};
export type SiteBatchRedeliverWebhookDeliveriesErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteBatchRedeliverWebhookDeliveriesError = SiteBatchRedeliverWebhookDeliveriesErrors[keyof SiteBatchRedeliverWebhookDeliveriesErrors];
export type SiteBatchRedeliverWebhookDeliveriesResponses = {
    200: WebhookBatchRedeliverEnvelope;
    201: WebhookBatchRedeliverEnvelope;
};
export type SiteBatchRedeliverWebhookDeliveriesResponse = SiteBatchRedeliverWebhookDeliveriesResponses[keyof SiteBatchRedeliverWebhookDeliveriesResponses];
export type SiteGetReconciliationCandidateData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        candidateId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/reconciliation/candidates/{candidateId}';
};
export type SiteGetReconciliationCandidateErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteGetReconciliationCandidateError = SiteGetReconciliationCandidateErrors[keyof SiteGetReconciliationCandidateErrors];
export type SiteGetReconciliationCandidateResponses = {
    200: MatchCandidateEnvelope;
};
export type SiteGetReconciliationCandidateResponse = SiteGetReconciliationCandidateResponses[keyof SiteGetReconciliationCandidateResponses];
export type SiteGetPaymentMatchData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        paymentMatchId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/reconciliation/matches/{paymentMatchId}';
};
export type SiteGetPaymentMatchErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteGetPaymentMatchError = SiteGetPaymentMatchErrors[keyof SiteGetPaymentMatchErrors];
export type SiteGetPaymentMatchResponses = {
    200: PaymentMatchEnvelope;
};
export type SiteGetPaymentMatchResponse = SiteGetPaymentMatchResponses[keyof SiteGetPaymentMatchResponses];
export type SiteGetFinancialExceptionData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        exceptionId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/reconciliation/exceptions/{exceptionId}';
};
export type SiteGetFinancialExceptionErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteGetFinancialExceptionError = SiteGetFinancialExceptionErrors[keyof SiteGetFinancialExceptionErrors];
export type SiteGetFinancialExceptionResponses = {
    200: FinancialExceptionEnvelope;
};
export type SiteGetFinancialExceptionResponse = SiteGetFinancialExceptionResponses[keyof SiteGetFinancialExceptionResponses];
export type SiteGetReconciliationLedgerEntryData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        ledgerEntryId: ResourceId;
    };
    query?: {
        order_id?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/reconciliation/ledger-entries/{ledgerEntryId}';
};
export type SiteGetReconciliationLedgerEntryErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteGetReconciliationLedgerEntryError = SiteGetReconciliationLedgerEntryErrors[keyof SiteGetReconciliationLedgerEntryErrors];
export type SiteGetReconciliationLedgerEntryResponses = {
    200: ReconciliationLedgerEntryEnvelope;
};
export type SiteGetReconciliationLedgerEntryResponse = SiteGetReconciliationLedgerEntryResponses[keyof SiteGetReconciliationLedgerEntryResponses];
export type SiteListLedgerEntryCandidatesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
        ledgerEntryId: ResourceId;
    };
    query?: {
        order_id?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/reconciliation/ledger-entries/{ledgerEntryId}/candidates';
};
export type SiteListLedgerEntryCandidatesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListLedgerEntryCandidatesError = SiteListLedgerEntryCandidatesErrors[keyof SiteListLedgerEntryCandidatesErrors];
export type SiteListLedgerEntryCandidatesResponses = {
    200: MatchCandidateListEnvelope;
};
export type SiteListLedgerEntryCandidatesResponse = SiteListLedgerEntryCandidatesResponses[keyof SiteListLedgerEntryCandidatesResponses];
export type SiteListManualSettlementLedgerEntriesData = {
    body?: never;
    headers?: {
        'X-Request-Id'?: string;
    };
    path: {
        clientId: string;
    };
    query: {
        order_id: string;
        q?: string;
        view?: 'recommended' | 'all';
        limit?: number;
        cursor?: string;
    };
    url: '/api/admin/v1/sites/{clientId}/reconciliation/settlements/manual/ledger-entries';
};
export type SiteListManualSettlementLedgerEntriesErrors = {
    401: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteListManualSettlementLedgerEntriesError = SiteListManualSettlementLedgerEntriesErrors[keyof SiteListManualSettlementLedgerEntriesErrors];
export type SiteListManualSettlementLedgerEntriesResponses = {
    200: {
        data: Array<ManualSettlementLedgerCandidate>;
        page: ManualSettlementPageInfo;
    };
};
export type SiteListManualSettlementLedgerEntriesResponse = SiteListManualSettlementLedgerEntriesResponses[keyof SiteListManualSettlementLedgerEntriesResponses];
export type SiteCreateManualSettlementData = {
    body: ManualSettlement;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/reconciliation/settlements/manual';
};
export type SiteCreateManualSettlementErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteCreateManualSettlementError = SiteCreateManualSettlementErrors[keyof SiteCreateManualSettlementErrors];
export type SiteCreateManualSettlementResponses = {
    200: FinancialDecisionEnvelope;
};
export type SiteCreateManualSettlementResponse = SiteCreateManualSettlementResponses[keyof SiteCreateManualSettlementResponses];
export type SiteReversePaymentSettlementData = {
    body: FinancialDecision;
    headers?: {
        'X-Request-Id'?: string;
        Origin?: string;
    };
    path: {
        clientId: string;
        paymentMatchId: ResourceId;
    };
    query?: never;
    url: '/api/admin/v1/sites/{clientId}/reconciliation/matches/{paymentMatchId}/actions/reverse';
};
export type SiteReversePaymentSettlementErrors = {
    400: ErrorEnvelope;
    401: ErrorEnvelope;
    403: ErrorEnvelope;
    404: ErrorEnvelope;
    409: ErrorEnvelope;
    413: ErrorEnvelope;
    415: ErrorEnvelope;
    422: ErrorEnvelope;
    503: ErrorEnvelope;
};
export type SiteReversePaymentSettlementError = SiteReversePaymentSettlementErrors[keyof SiteReversePaymentSettlementErrors];
export type SiteReversePaymentSettlementResponses = {
    200: FinancialDecisionEnvelope;
};
export type SiteReversePaymentSettlementResponse = SiteReversePaymentSettlementResponses[keyof SiteReversePaymentSettlementResponses];
export type ListSiteOverviewData = {
    body?: never;
    path?: never;
    query?: {
        q?: string;
        accepting_orders?: boolean;
        range?: 7 | 30 | 90;
        limit?: number;
        sort_by?: 'client_id' | 'amount' | 'work_items';
        cursor?: string;
    };
    url: '/api/admin/v1/sites/overview';
};
export type ListSiteOverviewErrors = {
    401: ErrorEnvelope;
    422: ErrorEnvelope;
    429: ErrorEnvelope;
};
export type ListSiteOverviewError = ListSiteOverviewErrors[keyof ListSiteOverviewErrors];
export type ListSiteOverviewResponses = {
    200: {
        total_confirmed_amount_cents?: number;
        total_sites?: number;
        total_accepting_sites?: number;
        data: Array<{
            client_id: string;
            api_client_id?: string;
            name: string;
            accepting_orders: boolean;
            notifications_enabled: boolean;
            confirmed_count: number;
            confirmed_amount_cents: number;
            pending_orders: number;
            work_items: number;
        }>;
        page: {
            next_cursor: string | null;
        };
    };
};
export type ListSiteOverviewResponse = ListSiteOverviewResponses[keyof ListSiteOverviewResponses];
export type ReceiveWebhookWebhookPayload = NativeWebhookBody;
export type ReceiveWebhookWebhookRequest = {
    body: ReceiveWebhookWebhookPayload;
    key: 'perpayPayment';
    path?: never;
    query?: never;
};

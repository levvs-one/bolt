import dayjs from 'dayjs';

export const NOTIFICATION_CONFIGS = {
    INFRA_BILLING_NODE_PAYMENT_IN_7_DAYS: {
        from: () => dayjs().utc().add(7, 'days').startOf('day').toDate(),
        to: () => dayjs().utc().add(8, 'days').startOf('day').toDate(),
    },
    INFRA_BILLING_NODE_PAYMENT_IN_48HRS: {
        from: () => dayjs().utc().add(2, 'days').startOf('day').toDate(),
        to: () => dayjs().utc().add(3, 'days').startOf('day').toDate(),
    },
    INFRA_BILLING_NODE_PAYMENT_IN_24HRS: {
        from: () => dayjs().utc().add(1, 'day').startOf('day').toDate(),
        to: () => dayjs().utc().add(2, 'days').startOf('day').toDate(),
    },
    INFRA_BILLING_NODE_PAYMENT_DUE_TODAY: {
        from: () => dayjs().utc().startOf('day').toDate(),
        to: () => dayjs().utc().add(1, 'day').startOf('day').toDate(),
    },
    INFRA_BILLING_NODE_PAYMENT_OVERDUE_24HRS: {
        from: () => dayjs().utc().subtract(1, 'day').startOf('day').toDate(),
        to: () => dayjs().utc().startOf('day').toDate(),
    },
    INFRA_BILLING_NODE_PAYMENT_OVERDUE_48HRS: {
        from: () => dayjs().utc().subtract(2, 'days').startOf('day').toDate(),
        to: () => dayjs().utc().subtract(1, 'day').startOf('day').toDate(),
    },
    INFRA_BILLING_NODE_PAYMENT_OVERDUE_7_DAYS: {
        from: () => dayjs().utc().subtract(7, 'days').startOf('day').toDate(),
        to: () => dayjs().utc().subtract(6, 'days').startOf('day').toDate(),
    },
} as const;

export type TBillingNodeNotificationType = keyof typeof NOTIFICATION_CONFIGS;

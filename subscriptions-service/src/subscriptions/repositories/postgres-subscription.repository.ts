import { Inject, Injectable } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { DATABASE_POOL } from '../../database/database.module';
import { SubscriptionEntity } from '../entities/subscription.entity';
import type { SubscriptionPeriod, SubscriptionPrice, SubscriptionStatus } from '../entities/subscription.entity';
import { ActiveSubscriptionExistsError, SubscriptionNotFoundError, SubscriptionPaymentConflictError } from './subscription.repository';
import type { NewSubscription, PaginatedSubscriptions, SubscriptionPriceRepository, SubscriptionRepository } from './subscription.repository';

interface SubscriptionRow extends QueryResultRow {
  id: string; user_id: string; period: SubscriptionPeriod; starts_at: Date; ends_at: Date;
  price: string; currency: string; status: SubscriptionEntity['status']; payment_reference: string | null;
  expiration_notification_sent_at: Date | null; created_at: Date;
}

function mapEntity(row: SubscriptionRow): SubscriptionEntity {
  return Object.assign(new SubscriptionEntity(), {
    id: row.id,
    userId: row.user_id,
    period: row.period,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    price: row.price,
    currency: row.currency,
    status: row.status,
    paymentReference: row.payment_reference,
    expirationNotificationSentAt: row.expiration_notification_sent_at,
    createdAt: row.created_at,
  });
}

@Injectable()
export class PostgresSubscriptionRepository implements SubscriptionRepository, SubscriptionPriceRepository {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool) {}

  async create(input: NewSubscription): Promise<SubscriptionEntity> {
    const status = input.status ?? 'ACTIVE';
    const paymentReference = input.paymentReference ?? null;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (status === 'ACTIVE') await this.assertNoActiveSubscription(client, input.userId);
      const { rows } = await client.query<SubscriptionRow>(
        `INSERT INTO subscriptions (user_id, period, starts_at, ends_at, price, currency, status, payment_reference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [input.userId, input.period, input.startsAt, input.endsAt, input.price, input.currency, status, paymentReference],
      );
      await client.query('COMMIT');
      return mapEntity(rows[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async assertNoActiveSubscription(client: PoolClient, userId: string): Promise<void> {
    // Serialize activations for this account, including its first subscription.
    await client.query('SELECT id FROM parking_auth_users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    const { rows } = await client.query(
      `SELECT 1 FROM subscriptions
       WHERE user_id = $1 AND status = 'ACTIVE' AND ends_at > statement_timestamp()
       LIMIT 1`,
      [userId],
    );
    if (rows.length) throw new ActiveSubscriptionExistsError();
  }

  async findByUserId(userId: string): Promise<SubscriptionEntity[]> {
    const { rows } = await this.pool.query<SubscriptionRow>(
      'SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY created_at DESC', [userId],
    );
    return rows.map(mapEntity);
  }

  async findById(id: string): Promise<SubscriptionEntity | null> {
    const { rows } = await this.pool.query<SubscriptionRow>(
      'SELECT * FROM subscriptions WHERE id = $1', [id],
    );
    return rows[0] ? mapEntity(rows[0]) : null;
  }

  async activateAfterPayment(id: string, paymentReference: string): Promise<SubscriptionEntity> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<SubscriptionRow>(
        'SELECT * FROM subscriptions WHERE id = $1 FOR UPDATE', [id],
      );
      if (!rows[0]) throw new SubscriptionNotFoundError('Subscription not found.');
      const current = mapEntity(rows[0]);
      if (current.status === 'ACTIVE' && current.paymentReference === paymentReference) {
        await client.query('COMMIT');
        return current;
      }
      if (current.status !== 'PENDING_PAYMENT') throw new SubscriptionPaymentConflictError('Subscription is not awaiting payment.');
      await this.assertNoActiveSubscription(client, current.userId);
      const { rows: updated } = await client.query<SubscriptionRow>(
        `UPDATE subscriptions SET status = 'ACTIVE', payment_reference = $2
         WHERE id = $1 RETURNING *`, [id, paymentReference],
      );
      await client.query('COMMIT');
      return mapEntity(updated[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async expireDueSubscriptions(at: Date): Promise<number> {
    const result = await this.pool.query(
      `UPDATE subscriptions SET status = 'EXPIRED'
       WHERE status = 'ACTIVE' AND ends_at <= $1`, [at],
    );
    return result.rowCount ?? 0;
  }

  async findExpiringBetween(from: Date, through: Date): Promise<SubscriptionEntity[]> {
    const { rows } = await this.pool.query<SubscriptionRow>(
      `SELECT * FROM subscriptions
       WHERE status = 'ACTIVE' AND expiration_notification_sent_at IS NULL
         AND ends_at > $1 AND ends_at <= $2
       ORDER BY ends_at, id LIMIT 1000`, [from, through],
    );
    return rows.map(mapEntity);
  }

  async claimExpirationNotification(id: string, sentAt: Date): Promise<SubscriptionEntity | null> {
    const through = new Date(sentAt.getTime() + 7 * 24 * 60 * 60 * 1000);
    const { rows } = await this.pool.query<SubscriptionRow>(
      `UPDATE subscriptions SET expiration_notification_sent_at = $2
       WHERE id = $1 AND status = 'ACTIVE'
         AND expiration_notification_sent_at IS NULL
         AND ends_at > $2 AND ends_at <= $3
       RETURNING *`, [id, sentAt, through],
    );
    return rows[0] ? mapEntity(rows[0]) : null;
  }

  async findActivePrice(period: SubscriptionPeriod): Promise<SubscriptionPrice | null> {
    const { rows } = await this.pool.query<{ period: SubscriptionPeriod; price: string; currency: string }>(
      `SELECT period, price::text AS price, currency FROM subscription_prices
       WHERE period = $1 AND active = TRUE`, [period],
    );
    return rows[0] ?? null;
  }

  async findAllActivePrices(): Promise<SubscriptionPrice[]> {
    const { rows } = await this.pool.query<{ period: SubscriptionPeriod; price: string; currency: string }>(
      `SELECT period, price::text AS price, currency FROM subscription_prices
       WHERE active = TRUE
       ORDER BY CASE period
         WHEN 'DAILY' THEN 1
         WHEN 'WEEKLY' THEN 2
         WHEN 'MONTHLY' THEN 3
         WHEN 'ANNUAL' THEN 4
         ELSE 5
       END, price ASC`,
    );
    return rows;
  }

  async findAllPrices(): Promise<SubscriptionPrice[]> {
    const { rows } = await this.pool.query<{
      period: SubscriptionPeriod;
      price: string;
      currency: string;
      active: boolean;
      updated_at: Date;
    }>(
      `SELECT period, price::text AS price, currency, active, updated_at
       FROM subscription_prices
       ORDER BY CASE period
         WHEN 'DAILY' THEN 1
         WHEN 'WEEKLY' THEN 2
         WHEN 'MONTHLY' THEN 3
         WHEN 'ANNUAL' THEN 4
         ELSE 5
       END, price ASC`,
    );
    return rows.map((r) => ({
      period: r.period,
      price: r.price,
      currency: r.currency,
      active: r.active,
      updatedAt: r.updated_at,
    }));
  }

  async updatePrice(period: SubscriptionPeriod, price: string, active: boolean): Promise<SubscriptionPrice> {
    const { rows } = await this.pool.query<{
      period: SubscriptionPeriod;
      price: string;
      currency: string;
      active: boolean;
      updated_at: Date;
    }>(
      `UPDATE subscription_prices
       SET price = $2, active = $3, updated_at = CURRENT_TIMESTAMP
       WHERE period = $1
       RETURNING period, price::text AS price, currency, active, updated_at`,
      [period, price, active],
    );
    if (!rows[0]) {
      throw new SubscriptionNotFoundError(`Formule ${period} introuvable.`);
    }
    return {
      period: rows[0].period,
      price: rows[0].price,
      currency: rows[0].currency,
      active: rows[0].active,
      updatedAt: rows[0].updated_at,
    };
  }

  async findAllPaginated(page: number, size: number, status?: SubscriptionStatus): Promise<PaginatedSubscriptions> {
    const offset = page * size;
    const countSql = `SELECT count(*)::int AS total FROM subscriptions WHERE ($1::text IS NULL OR status = $1)`;
    const countRes = await this.pool.query<{ total: number }>(countSql, [status ?? null]);
    const totalElements = countRes.rows[0]?.total ?? 0;
    const totalPages = Math.ceil(totalElements / size);

    const dataSql = `
      SELECT * FROM subscriptions
      WHERE ($1::text IS NULL OR status = $1)
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3
    `;
    const { rows } = await this.pool.query<SubscriptionRow>(dataSql, [status ?? null, size, offset]);
    return {
      content: rows.map(mapEntity),
      page,
      size,
      totalElements,
      totalPages,
    };
  }

  async cancel(id: string, userId: string): Promise<SubscriptionEntity> {
    const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id);
    if (!isUuid) {
      throw new SubscriptionNotFoundError('Subscription not found.');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<SubscriptionRow>(
        'SELECT * FROM subscriptions WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!rows[0] || rows[0].user_id !== userId) {
        throw new SubscriptionNotFoundError('Subscription not found.');
      }
      const current = mapEntity(rows[0]);
      if (current.status === 'EXPIRED' || current.status === 'CANCELLED') {
        throw new SubscriptionPaymentConflictError(
          `Subscription is already ${current.status.toLowerCase()}.`,
        );
      }
      if (current.status !== 'ACTIVE') {
        throw new SubscriptionPaymentConflictError(
          `Subscription in state ${current.status} cannot be cancelled.`,
        );
      }
      const { rows: updated } = await client.query<SubscriptionRow>(
        `UPDATE subscriptions SET status = 'CANCELLED' WHERE id = $1 RETURNING *`,
        [id],
      );
      await client.query('COMMIT');
      return mapEntity(updated[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async hasActiveSubscription(userId: string, start: Date, end: Date): Promise<boolean> {
    const { rows } = await this.pool.query(
      `SELECT 1 FROM subscriptions
       WHERE user_id = $1 AND status = 'ACTIVE'
         AND starts_at <= $2 AND ends_at >= $3
       LIMIT 1`,
      [userId, start, end],
    );
    return rows.length > 0;
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { runQuery, SURREAL } from '@heisreal/database';
import type { Surreal } from 'surrealdb';
import type { StaffRole } from './staff-clerk';

/** A row of the staff list (`staffMember`). */
export interface StaffRow {
  email: string;
  role: StaffRole;
  addedBy: string | null;
  addedAt: string;
}

/**
 * The staff list's table, `staffMember`, one row per staff email. The database refuses a change
 * that would leave no Admin (`staff:last_admin`, thrown as it is).
 */
@Injectable()
export class StaffStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Everyone on the list, by email. */
  async list(): Promise<StaffRow[]> {
    const [rows] = (await runQuery(
      this.db,
      `SELECT email, role, addedBy ?? NULL AS addedBy, addedAt FROM staffMember ORDER BY email;`,
    )) as [StaffRow[]];
    return rows;
  }

  /** `email`'s role on the list; null when they aren't on it. */
  async role(email: string): Promise<StaffRole | null> {
    const [role] = (await runQuery(
      this.db,
      `SELECT VALUE role FROM ONLY type::record('staffMember', $email);`,
      { email },
    )) as [StaffRole | null];
    return role ?? null;
  }

  /** How many Admins the list has. */
  async admins(): Promise<number> {
    const [n] = (await runQuery(
      this.db,
      `count(SELECT VALUE id FROM staffMember WHERE role = 'Admin');`,
    )) as [number];
    return n;
  }

  /**
   * Gives `email` the role `role` on the list (adding them, named as added by `addedBy`), or
   * takes them off it (`null`).
   */
  async write(
    email: string,
    role: StaffRole | null,
    addedBy: string | null,
  ): Promise<void> {
    await runQuery(
      this.db,
      role === null
        ? `DELETE type::record('staffMember', $email);`
        : `IF (SELECT VALUE id FROM ONLY type::record('staffMember', $email)) = NONE {
             CREATE type::record('staffMember', $email)
               CONTENT { email: $email, role: $role, addedBy: $addedBy } RETURN NONE;
           } ELSE {
             UPDATE type::record('staffMember', $email) SET role = $role RETURN NONE;
           };`,
      { email, role, addedBy: addedBy ?? undefined },
    );
  }
}

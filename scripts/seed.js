import fs from "node:fs/promises";

import { pool, closeDatabasePool } from "../src/core/database/pool.js";
import {
    DEV_SEED_ACCOUNTS,
    seedRichDevelopmentData
} from "../src/database/seeds/002_dev_rich_seed.js";

const seedFile = new URL(
    "../src/database/seeds/001_pilot_school_seed.sql",
    import.meta.url
);

const main = async () => {
    const connection = await pool.getConnection();

    try {
        const sql = await fs.readFile(seedFile, "utf8");

        const statements = sql
            .split(";")
            .map((statement) => statement.trim())
            .filter(Boolean);

        await connection.beginTransaction();

        for (const statement of statements) {
            await connection.query(statement);
        }

        await connection.commit();
        console.log("001 Pilot school baseline seed completed.");
    } catch (error) {
        await connection.rollback();
        console.error("Baseline seed execution failed:", error);
        process.exitCode = 1;
        connection.release();
        await closeDatabasePool();
        return;
    }

    connection.release();

    try {
        await seedRichDevelopmentData();
        console.log("002 Rich development content seed completed.");
        console.log(`School Code: ${DEV_SEED_ACCOUNTS.schoolCode}`);
        console.log(`Admin:   ${DEV_SEED_ACCOUNTS.admin.email} / Admin@12345`);
        console.log(`Course Admin: courseadmin@pilotschool.example / CourseAdmin@12345`);
        for (const t of DEV_SEED_ACCOUNTS.teachers) {
            console.log(`Teacher: ${t.email} / Teacher@12345 (${t.scope})`);
        }
        for (const s of DEV_SEED_ACCOUNTS.students) {
            console.log(`Student: ${s.email} / Student@12345 (${s.scope})`);
        }
    } catch (error) {
        console.error("Rich development seed execution failed:", error);
        process.exitCode = 1;
    } finally {
        await closeDatabasePool();
    }
};

main();

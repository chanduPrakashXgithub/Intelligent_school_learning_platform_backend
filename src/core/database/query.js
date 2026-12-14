import { pool } from "./pool.js";

/**
 * Executes parameterized SELECT queries using either the shared pool or an active transaction connection.
 */
export const executeQuery = async (sql, params = [], executor = pool) => {
    const target = executor ?? pool;
    const [rows] = await target.execute(sql, params);
    return rows;
};

/**
 * Executes parameterized INSERT, UPDATE, or DELETE queries using either the pool or an active transaction connection.
 */
export const executeMutation = async (sql, params = [], executor = pool) => {
    const target = executor ?? pool;
    const [result] = await target.execute(sql, params);

    return {
        affectedRows: result.affectedRows,
        insertId: result.insertId,
        changedRows: result.changedRows
    };
};

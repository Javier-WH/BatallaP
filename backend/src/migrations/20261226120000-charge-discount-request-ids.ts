import { QueryInterface, DataTypes } from 'sequelize';

// Idempotency keys for manual debts and discounts: the form sends one id per
// opening, so a double click / lagging retry returns the row already created
// instead of inserting a second one (same mechanism payments already use).
const TARGETS = [
  { table: 'charges', index: 'charges_client_request_id_unique' },
  { table: 'inscription_discounts', index: 'inscription_discounts_client_request_id_unique' },
];

export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    for (const { table, index } of TARGETS) {
      const columns = await queryInterface.describeTable(table);
      if (!columns.clientRequestId) {
        await queryInterface.addColumn(table, 'clientRequestId', { type: DataTypes.STRING(64), allowNull: true });
        await queryInterface.addIndex(table, ['clientRequestId'], { unique: true, name: index });
      }
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    for (const { table, index } of TARGETS) {
      await queryInterface.removeIndex(table, index);
      await queryInterface.removeColumn(table, 'clientRequestId');
    }
  },
};

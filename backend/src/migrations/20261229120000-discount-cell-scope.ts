import { QueryInterface, DataTypes } from 'sequelize';

// "Completar saldo" on the enrollment now waives the WHOLE enrollment cell —
// including manual extras such as the uniform — through a new 'casilla' discount
// scope. The cell can mix currencies, so those pooled rules carry the currency
// they waive (one rule per currency).
export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    const columns = await queryInterface.describeTable('inscription_discounts');
    if (!columns.currency) {
      await queryInterface.addColumn('inscription_discounts', 'currency', { type: DataTypes.STRING(10), allowNull: true });
    }
    if (queryInterface.sequelize.getDialect() === 'mysql') {
      await queryInterface.sequelize.query(
        "ALTER TABLE inscription_discounts MODIFY COLUMN appliesTo ENUM('mensualidad','matricula','todo','casilla') NOT NULL DEFAULT 'todo'",
      );
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.sequelize.query("DELETE FROM inscription_discounts WHERE appliesTo = 'casilla'");
    if (queryInterface.sequelize.getDialect() === 'mysql') {
      await queryInterface.sequelize.query(
        "ALTER TABLE inscription_discounts MODIFY COLUMN appliesTo ENUM('mensualidad','matricula','todo') NOT NULL DEFAULT 'todo'",
      );
    }
    await queryInterface.removeColumn('inscription_discounts', 'currency');
  },
};

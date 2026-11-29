import { QueryInterface, DataTypes } from 'sequelize';

// Occasional collections ("colaboraciones": Christmas activities, carnival…): a catalog row per
// collaboration and a charge of type 'colaboracion' per student that points to it.
const TYPES_WITH = "'mensualidad','matricula','gastos_administrativos','item','otro','colaboracion'";
const TYPES_WITHOUT = "'mensualidad','matricula','gastos_administrativos','item','otro'";

export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes('collaborations')) {
      await queryInterface.createTable('collaborations', {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        schoolPeriodId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'school_periods', key: 'id' } },
        name: { type: DataTypes.STRING(120), allowNull: false },
        amount: { type: DataTypes.DECIMAL(18, 2), allowNull: false },
        currency: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'VES' },
        startDate: { type: DataTypes.DATEONLY, allowNull: false },
        endDate: { type: DataTypes.DATEONLY, allowNull: false },
        description: { type: DataTypes.TEXT, allowNull: true },
        active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        createdByPersonId: { type: DataTypes.INTEGER, allowNull: true },
        createdAt: { type: DataTypes.DATE, allowNull: false },
        updatedAt: { type: DataTypes.DATE, allowNull: false },
      });
      await queryInterface.addIndex('collaborations', ['schoolPeriodId']);
    } else {
      // A development database may hold the first version of this table, which had no collection window.
      const existing = await queryInterface.describeTable('collaborations');
      for (const column of ['startDate', 'endDate']) {
        if (!existing[column]) {
          await queryInterface.addColumn('collaborations', column, { type: DataTypes.DATEONLY, allowNull: false, defaultValue: '1970-01-01' });
        }
      }
    }
    const columns = await queryInterface.describeTable('charges');
    if (!columns.collaborationId) {
      await queryInterface.addColumn('charges', 'collaborationId', {
        type: DataTypes.INTEGER, allowNull: true, references: { model: 'collaborations', key: 'id' },
      });
      await queryInterface.addIndex('charges', ['collaborationId']);
    }
    if (queryInterface.sequelize.getDialect() === 'mysql') {
      await queryInterface.sequelize.query(`ALTER TABLE \`charges\` MODIFY COLUMN \`type\` ENUM(${TYPES_WITH}) NOT NULL`);
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.sequelize.query("DELETE FROM `payment_allocations` WHERE `chargeId` IN (SELECT `id` FROM `charges` WHERE `type` = 'colaboracion')");
    await queryInterface.sequelize.query("DELETE FROM `charges` WHERE `type` = 'colaboracion'");
    if (queryInterface.sequelize.getDialect() === 'mysql') {
      await queryInterface.sequelize.query(`ALTER TABLE \`charges\` MODIFY COLUMN \`type\` ENUM(${TYPES_WITHOUT}) NOT NULL`);
    }
    await queryInterface.removeColumn('charges', 'collaborationId');
    await queryInterface.dropTable('collaborations');
  },
};

import { QueryInterface, DataTypes } from 'sequelize';

// Employment data for the payroll report ("nómina del personal"): staff
// classification, free-text position and a per-day work schedule. All optional
// — existing staff keep them NULL and stay out of the payroll export until
// someone fills their staffType.
export default {
  async up(queryInterface: QueryInterface): Promise<void> {
    const columns = await queryInterface.describeTable('people');
    if (!columns.staffType) {
      await queryInterface.addColumn('people', 'staffType', {
        type: DataTypes.ENUM('docente', 'administrativo', 'obrero', 'otro'),
        allowNull: true,
      });
    }
    if (!columns.position) {
      await queryInterface.addColumn('people', 'position', {
        type: DataTypes.STRING(120),
        allowNull: true,
      });
    }
    if (!columns.workSchedule) {
      await queryInterface.addColumn('people', 'workSchedule', {
        // JSON array of { day: 'lunes'..'domingo', start: 'HH:MM', end: 'HH:MM' }.
        // Days absent from the array are days off. SQLite stores it as TEXT.
        type: DataTypes.JSON,
        allowNull: true,
      });
    }
  },

  async down(queryInterface: QueryInterface): Promise<void> {
    await queryInterface.removeColumn('people', 'staffType');
    await queryInterface.removeColumn('people', 'position');
    await queryInterface.removeColumn('people', 'workSchedule');
  },
};

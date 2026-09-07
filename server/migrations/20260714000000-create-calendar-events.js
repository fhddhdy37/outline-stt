"use strict";

module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        "calendarEvents",
        {
          id: {
            type: Sequelize.UUID,
            allowNull: false,
            primaryKey: true,
          },
          title: {
            type: Sequelize.STRING,
            allowNull: false,
          },
          start: {
            type: Sequelize.DATE,
            allowNull: false,
          },
          end: {
            type: Sequelize.DATE,
            allowNull: true,
          },
          allDay: {
            type: Sequelize.BOOLEAN,
            allowNull: false,
            defaultValue: false,
          },
          recurrence: {
            type: Sequelize.JSONB,
            allowNull: true,
          },
          documentId: {
            type: Sequelize.UUID,
            allowNull: true,
            onDelete: "cascade",
            references: {
              model: "documents",
            },
          },
          collectionId: {
            type: Sequelize.UUID,
            allowNull: true,
            onDelete: "cascade",
            references: {
              model: "collections",
            },
          },
          teamId: {
            type: Sequelize.UUID,
            allowNull: false,
            onDelete: "cascade",
            references: {
              model: "teams",
            },
          },
          createdById: {
            type: Sequelize.UUID,
            allowNull: false,
            references: {
              model: "users",
            },
          },
          createdAt: {
            type: Sequelize.DATE,
            allowNull: false,
          },
          updatedAt: {
            type: Sequelize.DATE,
            allowNull: false,
          },
        },
        { transaction }
      );

      await queryInterface.addIndex("calendarEvents", ["teamId"], {
        transaction,
      });
      await queryInterface.addIndex("calendarEvents", ["documentId"], {
        transaction,
      });
      await queryInterface.addIndex("calendarEvents", ["start"], {
        transaction,
      });
    });
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeIndex("calendarEvents", ["start"], {
        transaction,
      });
      await queryInterface.removeIndex("calendarEvents", ["documentId"], {
        transaction,
      });
      await queryInterface.removeIndex("calendarEvents", ["teamId"], {
        transaction,
      });
      await queryInterface.dropTable("calendarEvents", { transaction });
    });
  },
};

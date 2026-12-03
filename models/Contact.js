'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Contact extends Model {
    static associate(models) {
      Contact.belongsTo(models.User, { foreignKey: 'userId', onDelete: 'CASCADE' });
      Contact.belongsTo(models.WhatsAppAccount, { foreignKey: 'accountId', onDelete: 'CASCADE' });
    }
  }
  Contact.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      accountId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      // JID mentah: 628xxx@s.whatsapp.net | xxx@lid | xxx@g.us
      jid: {
        type: DataTypes.STRING,
        allowNull: false,
      },
      // 'contact' = orang, 'group' = grup WhatsApp
      type: {
        type: DataTypes.ENUM('contact', 'group'),
        allowNull: false,
        defaultValue: 'contact',
      },
      // Nomor HP hasil pemetaan LID -> nomor (null bila belum terpetakan)
      phone: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      // Nama tampilan (dari kontak HP / pushName / USync / manual)
      name: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      // Asal nama: pushName | contacts-event | usync | group-metadata | manual
      // 'manual' = diisi pengguna lewat halaman Kontak, tidak pernah ditimpa otomatis.
      source: {
        type: DataTypes.ENUM('pushName', 'contacts-event', 'usync', 'group-metadata', 'manual'),
        allowNull: false,
        defaultValue: 'pushName',
      },
      lastSeenAt: {
        type: DataTypes.DATE,
        allowNull: true,
      },
    },
    {
      sequelize,
      modelName: 'Contact',
      indexes: [
        { unique: true, fields: ['accountId', 'jid'] },
        { fields: ['accountId', 'type'] },
      ],
    }
  );
  return Contact;
};

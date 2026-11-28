#
# Copyright (C) 2017-2026 SaintVamp
#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI Support for SV Tool (AliDDNS + Nginx Token Block)
LUCI_DEPENDS:=+bash +curl +wget-ssl +openssl-util
PKG_NAME:=luci-app-svtool

define Package/$(PKG_NAME)/conffiles
/etc/config/aliddns
/etc/config/svtool_tokenblock
endef

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature

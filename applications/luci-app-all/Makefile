#
# Copyright (C) 2008-2014 The LuCI Team <luci@lists.subsignal.org>
#
# This is free software, licensed under the Apache License, Version 2.0 .
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=all SV-wrt need software
LUCI_DEPENDS:= \
	+luci-app-wol +luci-app-svtool +luci \
	+nginx-full +PACKAGE_luci-app-all:nginx-mod-stream \
	+openssh-client +openssh-server +openssh-sftp-server +openssh-sftp-client \
	+luci-i18n-base-zh-cn \
	+luci-i18n-firewall-zh-cn \
	+luci-i18n-package-manager-zh-cn \
	+luci-i18n-svtool-zh-cn \
	+luci-i18n-wol-zh-cn
PKG_NAME:=luci-app-all

include ../../luci.mk

# call BuildPackage - OpenWrt buildroot signature

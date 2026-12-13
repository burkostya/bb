#!/usr/bin/env python3
"""Verify the trust policy referenced by the compiled Android manifest."""

import argparse
import re
import subprocess
import xml.etree.ElementTree as ET


def output(*command):
    return subprocess.check_output(command, text=True)


def shape(element):
    return (element.tag, element.attrib, [shape(child) for child in element])


def verify(apk, aapt2, apkanalyzer):
    resources = output(aapt2, "dump", "resources", apk)
    entry = re.search(
        r"^[ \t]*resource (0x[\da-f]+) (?:[^\s:]+:)?xml/bb_network_security_config\b[^\n]*\n"
        r"((?:[ \t]*\([^\n]*\n)*)",
        resources,
        re.MULTILINE,
    )
    if entry is None:
        raise ValueError("packaged bb network security resource is missing")
    resource_id, configurations = entry.groups()
    file = re.fullmatch(r"\s*\(\) \(file\) (\S+)[^\n]*\n", configurations)
    if file is None:
        raise ValueError("expected one unqualified bb network security XML")
    application = ET.fromstring(output(apkanalyzer, "manifest", "print", apk)).find(
        "application"
    )
    xmlns = "{http://schemas.android.com/apk/res/android}"
    if application is None or application.get(xmlns + "networkSecurityConfig") not in {
        f"@ref/{resource_id}",
        f"@{resource_id}",
        "@xml/bb_network_security_config",
    }:
        raise ValueError("packaged application does not reference the bb network policy")
    policy = ET.fromstring(
        output(apkanalyzer, "resources", "xml", "--file", "/" + file[1], apk)
    )
    expected = ET.fromstring("""
        <network-security-config>
          <base-config cleartextTrafficPermitted="true">
            <trust-anchors>
              <certificates src="system" />
              <certificates src="user" />
            </trust-anchors>
          </base-config>
        </network-security-config>
    """)
    if shape(policy) != shape(expected):
        raise ValueError("packaged network policy differs from the system + user CA policy")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk")
    parser.add_argument("--aapt2", required=True)
    parser.add_argument("--apkanalyzer", default="apkanalyzer")
    args = parser.parse_args()
    try:
        verify(args.apk, args.aapt2, args.apkanalyzer)
    except (ValueError, ET.ParseError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"APK trust policy verification failed: {error}\n")
    print("Verified compiled APK: Android system and user CA stores, no bundled CA or domain rule")
